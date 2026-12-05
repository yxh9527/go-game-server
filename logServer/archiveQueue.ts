/// <reference lib="es2024.promise" />

import fs from "node:fs/promises";
import path from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import {
  compressLogFileIntoArchive,
  formatLogDate,
  removeExcessArchives,
  removeOrphanArchiveReceipts,
  type CompressLogFileResult,
  type PublishedArchiveIndex,
} from "./utils/archiveLogs";

type ArchiveQueueOptions = {
  logFilePath: string;
  maxPendingArchiveBytes: number;
  archiveShutdownTimeoutMs?: number;
  retentionMs?: number;
  maxArchiveCount?: number;
  dropRotatedFile?: boolean;
  now?: () => Date;
  onArchiveCreated?: (archiveFilePath: string, archivedBytes: number) => void;
  onArchiveRemoved?: (archiveFilePath: string, reason: "expired" | "excess") => void;
  onArchiveFailed?: (sourceFilePath: string, error: unknown) => void;
};

type Entry = {
  filePath: string;
  date: string;
  bytes: number;
  queuedAt: number;
  attempts: number;
  retryAt: number;
  committed?: CompressLogFileResult;
};

type FailureCode =
  | "ARCHIVE_INVENTORY_FAILED"
  | "ARCHIVE_INVALID_SEGMENT"
  | "ARCHIVE_RAW_MISSING"
  | "ARCHIVE_COMPRESSION_FAILED"
  | "ARCHIVE_RAW_CLEANUP_FAILED"
  | "ARCHIVE_TEMP_CLEANUP_FAILED"
  | "ARCHIVE_RECEIPT_CLEANUP_FAILED"
  | "ARCHIVE_RETENTION_FAILED"
  | "ARCHIVE_CALLBACK_FAILED"
  | "ARCHIVE_QUEUE_CLOSED"
  | "ARCHIVE_WORKER_FAILED"
  | "ARCHIVE_SHUTDOWN_TIMEOUT";

class ArchiveQueueError extends Error {
  readonly code: FailureCode;

  constructor(code: FailureCode, message: string, cause?: unknown) {
    super(message, { cause });
    this.code = code;
    this.name = "ArchiveQueueError";
  }
}

const retryBaseMs = 1000;
const retryMaxMs = 60000;
const defaultShutdownTimeoutMs = 1000;
const pruneBatchSize = 32;
const retentionIntervalMs = 60 * 60 * 1000;
const staleTempAgeMs = 24 * 60 * 60 * 1000;

/** 用单调时钟计算退避，不受系统时钟回拨影响。 */
function retryAt(attempts: number): number {
  return performance.now() + Math.min(retryMaxMs, retryBaseMs * 2 ** (attempts - 1));
}

/** 文件系统错误按错误码分流，缺少错误码时保留原异常。 */
function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

/** 只回收确认已退出的进程留下的临时文件。 */
function isDeadPid(pid: number): boolean {
  if (pid > 0x7fffffff || pid === process.pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasCode(error, "ESRCH");
  }
}

/** 活动文件重开成功后，写入器才把旧分片交给归档队列。 */
export class ArchiveQueue {
  private readonly directory: string;
  private readonly archiveBaseName: string;
  private readonly rotatedPrefix: string;
  private readonly tempPattern: RegExp;
  private readonly controller = new AbortController();
  private readonly entries = new Map<string, Entry>();
  private pendingBytes = 0;
  private started = false;
  private running = false;
  private inventoried = false;
  private readonly inventoryReady = Promise.withResolvers<boolean>();
  private inventoryAttempts = 0;
  private inventoryRetryAt = 0;
  private startupNames: string[] | null = null;
  private recoveredArchives: PublishedArchiveIndex | undefined;
  private archivesSincePrune = 0;
  private retentionDue = false;
  private retentionTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private shutdownTimer: NodeJS.Timeout | undefined;
  private closePromise: Promise<void> | undefined;
  private finishClose: (() => void) | undefined;

  private readonly options: ArchiveQueueOptions;

  constructor(options: ArchiveQueueOptions) {
    this.options = options;
    this.directory = path.dirname(options.logFilePath);
    const fileName = path.basename(options.logFilePath);
    this.archiveBaseName = path.basename(fileName, path.extname(fileName));
    this.rotatedPrefix = `${fileName}.rotating-`;
    const escapedBaseName = this.archiveBaseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.tempPattern = new RegExp(
      `^${escapedBaseName}\\.\\d{4}-\\d{2}-\\d{2}\\.\\d+\\.log\\.gz\\.tmp-([1-9]\\d*)(?:-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$`,
    );
  }

  /** 在后台盘点、压缩已有分片，不阻塞服务监听。 */
  start(): void {
    this.started = true;
    this.schedule();
  }

  /** 写入等到盘点成功或队列关闭，不把退避中的未知预算当作预算用尽。 */
  waitForInventory(): Promise<boolean> {
    this.start();
    return this.inventoryReady.promise;
  }

  /** 没有积压时允许一份超预算分片，避免历史大文件永远无法切走。 */
  canRotate(bytes: number): boolean {
    return (
      this.inventoried &&
      !this.closePromise &&
      (this.entries.size === 0 ||
        this.pendingBytes + bytes <= this.options.maxPendingArchiveBytes)
    );
  }

  /** 先记账再调度压缩，防止下一次切分误判剩余空间。 */
  enqueue(filePath: string, date: string, bytes: number): void {
    if (this.closePromise) {
      this.report(filePath, "ARCHIVE_QUEUE_CLOSED", "Queue closed; raw file left for restart");
      return;
    }
    this.add(filePath, date, bytes, Date.now());
    this.schedule();
  }

  /** 用原始字节数和最老分片时间定位积压。 */
  getBacklog(): { pendingBytes: number; oldestAt: number | null } {
    let oldestAt: number | null = null;
    for (const entry of this.entries.values()) {
      oldestAt = oldestAt === null ? entry.queuedAt : Math.min(oldestAt, entry.queuedAt);
    }
    return { pendingBytes: this.pendingBytes, oldestAt };
  }

  /** 限时等待压缩；超时取消 gzip，未完成任务的源文件留到下次启动。 */
  close(): Promise<void> {
    if (!this.closePromise) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.closePromise = promise;
      clearInterval(this.retentionTimer);
      this.retentionDue = false;
      this.finishClose = resolve;
      this.shutdownTimer = setTimeout(() => {
        const error = new ArchiveQueueError(
          "ARCHIVE_SHUTDOWN_TIMEOUT",
          `Archive drain timed out with ${this.entries.size} raw segments (${this.pendingBytes} known bytes) pending`,
        );
        try {
          this.controller.abort(error);
          this.reportError(this.options.logFilePath, error);
        } finally {
          this.inventoryReady.resolve(false);
          clearTimeout(this.retryTimer);
          // 不支持 AbortSignal 的文件系统调用可能仍在收尾，退出不继续等待。
          this.resolveClose();
        }
      }, this.options.archiveShutdownTimeoutMs ?? defaultShutdownTimeoutMs);
      this.start();
    }
    return this.closePromise;
  }

  /** 盘点重试时可能再次遇到旧分片，同一个文件只入账一次。 */
  private add(filePath: string, date: string, bytes: number, queuedAt: number): void {
    if (!this.entries.has(filePath)) {
      this.entries.set(filePath, { filePath, date, bytes, queuedAt, attempts: 0, retryAt: 0 });
      this.pendingBytes += bytes;
    }
  }

  /** 失败的分片退避期间，不挡住其它可压缩分片。 */
  private schedule(): void {
    if (!this.started || this.running || this.controller.signal.aborted) {
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const now = performance.now();
    if (!this.inventoried) {
      if (this.inventoryRetryAt > now) {
        this.wakeAt(this.inventoryRetryAt, now);
        return;
      }
      void this.run(() => this.inventory());
      return;
    }
    if (this.startupNames) {
      const names = this.startupNames;
      this.startupNames = null;
      void this.run(async () => {
        await this.cleanTemps(names);
        this.recoveredArchives = await removeOrphanArchiveReceipts(
          this.directory,
          this.archiveBaseName,
          this.rotatedPrefix,
          names,
          this.controller.signal,
          (file, error) => this.report(
            file,
            "ARCHIVE_RECEIPT_CLEANUP_FAILED",
            "Could not remove orphan archive receipt",
            error,
          ),
        );
        await this.prune(names);
      });
      return;
    }
    if (this.retentionDue || this.archivesSincePrune >= pruneBatchSize) {
      void this.run(() => this.prune());
      return;
    }
    let nextAt = Infinity;
    for (const entry of this.entries.values()) {
      if (entry.retryAt <= now) {
        void this.run(() => this.process(entry), entry);
        return;
      }
      nextAt = Math.min(nextAt, entry.retryAt);
    }
    if (this.archivesSincePrune > 0) {
      void this.run(() => this.prune());
      return;
    }
    if (nextAt < Infinity) {
      this.wakeAt(nextAt, now);
    } else {
      this.resolveClose();
    }
  }

  /** 任务成功或失败都要释放串行执行位置，再挑下一项。 */
  private async run(work: () => Promise<void>, entry?: Entry): Promise<void> {
    this.running = true;
    try {
      await work();
    } catch (error) {
      if (entry && this.entries.has(entry.filePath)) {
        // 未预期的错误也要退避，避免同一分片反复抢占队列。
        entry.retryAt = retryAt(++entry.attempts);
      } else if (!this.inventoried) {
        this.inventoryRetryAt = retryAt(++this.inventoryAttempts);
      }
      this.report(
        entry?.filePath ?? this.options.logFilePath,
        "ARCHIVE_WORKER_FAILED",
        "Unexpected archive worker failure",
        error,
      );
    } finally {
      this.running = false;
      this.schedule();
    }
  }

  /** 后台重试定时器不能阻止 Node 退出。 */
  private wakeAt(at: number, now: number): void {
    this.retryTimer = setTimeout(() => this.schedule(), Math.ceil(at - now));
    this.retryTimer.unref();
  }

  /** 提前排空时取消退出期限，避免再报超时。 */
  private resolveClose(): void {
    clearTimeout(this.shutdownTimer);
    this.finishClose?.();
    this.finishClose = undefined;
  }

  /** 盘点只统计普通原始文件，压缩与清理在盘点后进行。 */
  private async inventory(): Promise<void> {
    let inspecting = this.directory;
    const { signal } = this.controller;
    try {
      const names = await fs.readdir(this.directory);
      for (const name of names) {
        signal.throwIfAborted();
        if (!name.startsWith(this.rotatedPrefix)) {
          continue;
        }
        inspecting = path.join(this.directory, name);
        const info = await fs.lstat(inspecting).catch((error: unknown) => {
          if (!hasCode(error, "ENOENT")) {
            throw error;
          }
          return null;
        });
        if (!info) {
          continue;
        }
        if (!info.isFile()) {
          this.report(inspecting, "ARCHIVE_INVALID_SEGMENT", "Rotated path is not a regular file");
          continue;
        }
        this.add(inspecting, formatLogDate(info.mtime), info.size, info.mtimeMs);
      }
      signal.throwIfAborted();
      this.startupNames = names;
      this.inventoried = true;
      if (!this.closePromise) {
        // 即使没有新的切分，过期归档仍由同一个串行工作器清理。
        this.retentionTimer = setInterval(() => {
          this.retentionDue = true;
          this.schedule();
        }, retentionIntervalMs).unref();
      }
      this.inventoryReady.resolve(true);
    } catch (error) {
      if (!signal.aborted) {
        this.inventoryRetryAt = retryAt(++this.inventoryAttempts);
        this.report(inspecting, "ARCHIVE_INVENTORY_FAILED", "Could not inventory raw segments", error);
      }
    }
  }

  /** 仅回收命名匹配且属于已退出进程的旧临时文件。 */
  private async cleanTemps(names: string[]): Promise<void> {
    const { signal } = this.controller;
    for (const name of names) {
      if (signal.aborted) {
        return;
      }
      const match = this.tempPattern.exec(name);
      if (!match) {
        continue;
      }
      const filePath = path.join(this.directory, name);
      try {
        const info = await fs.lstat(filePath);
        const pid = Number(match[1]);
        // 不跟随符号链接，也不删除目录。
        if (
          !signal.aborted &&
          info.isFile() &&
          Date.now() - info.mtimeMs >= staleTempAgeMs &&
          isDeadPid(pid)
        ) {
          await fs.rm(filePath, { force: true });
        }
      } catch (error) {
        if (!hasCode(error, "ENOENT")) {
          this.report(filePath, "ARCHIVE_TEMP_CLEANUP_FAILED", "Could not remove stale archive temp", error);
        }
      }
    }
  }

  /** 先提交 gzip 再删除原始分片；删除失败时只重试删除，不重复压缩。 */
  private async process(entry: Entry): Promise<void> {
    const { signal } = this.controller;
    const shouldCompress = !this.options.dropRotatedFile && entry.bytes !== 0;
    try {
      if (shouldCompress && !entry.committed) {
        entry.committed = await compressLogFileIntoArchive(entry.filePath, {
          archiveBaseName: this.archiveBaseName,
          archiveDirectory: this.directory,
          date: entry.date,
          signal,
          removeSource: false,
          publishedArchives: this.recoveredArchives,
        });
      }
      signal.throwIfAborted();
      await fs.rm(entry.filePath);
    } catch (error) {
      if (signal.aborted && (error === signal.reason || hasCode(error, "ABORT_ERR"))) {
        return;
      }
      if (hasCode(error, "ENOENT")) {
        const missing = await fs.lstat(entry.filePath).then(
          () => false,
          (checkError: unknown) => hasCode(checkError, "ENOENT"),
        );
        if (signal.aborted) {
          return;
        }
        if (missing) {
          this.report(
            entry.filePath,
            "ARCHIVE_RAW_MISSING",
            "Raw segment disappeared before archive cleanup completed",
            error,
          );
          await this.complete(entry);
          return;
        }
      }
      entry.retryAt = retryAt(++entry.attempts);
      if (shouldCompress && !entry.committed) {
        this.report(
          entry.filePath,
          "ARCHIVE_COMPRESSION_FAILED",
          "Could not commit gzip; raw file retained",
          error,
        );
      } else {
        this.report(entry.filePath, "ARCHIVE_RAW_CLEANUP_FAILED", "Could not remove raw segment", error);
      }
      return;
    }
    await this.complete(entry);
  }

  private async complete(entry: Entry): Promise<void> {
    this.entries.delete(entry.filePath);
    this.pendingBytes -= entry.bytes;
    if (entry.committed) {
      const { archiveFilePath, archivedBytes, receiptFilePath } = entry.committed;
      if (receiptFilePath) {
        try {
          await fs.rm(receiptFilePath, { force: true });
        } catch (error) {
          this.report(receiptFilePath, "ARCHIVE_RECEIPT_CLEANUP_FAILED", "Could not remove archive receipt", error);
        }
      }
      this.notify(archiveFilePath, () => this.options.onArchiveCreated?.(archiveFilePath, archivedBytes));
      this.archivesSincePrune += 1;
    }
  }

  /** 保留策略只清理已提交的 gzip，不碰待归档原文件。 */
  private async prune(names?: string[]): Promise<void> {
    this.retentionDue = false;
    this.archivesSincePrune = 0;
    const { signal } = this.controller;
    try {
      signal.throwIfAborted();
      await removeExcessArchives(this.directory, this.archiveBaseName, {
        pendingReceiptSourcePrefix: this.rotatedPrefix,
        names,
        retentionMs: this.options.retentionMs,
        maxArchiveCount: this.options.maxArchiveCount,
        now: this.options.now?.(),
        signal,
        onRemoved: (file, reason) =>
          this.notify(file, () => this.options.onArchiveRemoved?.(file, reason)),
        onRemoveFailed: (file, error) =>
          this.report(file, "ARCHIVE_RETENTION_FAILED", "Could not prune archives", error),
      });
    } catch (error) {
      if (error !== signal.reason || !signal.aborted) {
        this.report(this.directory, "ARCHIVE_RETENTION_FAILED", "Could not prune archives", error);
      }
    }
  }

  /** 运维通知抛错不能阻断下一份归档。 */
  private notify(filePath: string, callback: () => unknown): void {
    try {
      const result = callback();
      if (result !== undefined) {
        void Promise.resolve(result).catch((error: unknown) => {
          this.report(filePath, "ARCHIVE_CALLBACK_FAILED", "Archive notification failed", error);
        });
      }
    } catch (error) {
      this.report(filePath, "ARCHIVE_CALLBACK_FAILED", "Archive notification failed", error);
    }
  }

  /** 记录分片和失败阶段，便于区分压缩失败和磁盘清理失败。 */
  private report(filePath: string, code: FailureCode, message: string, cause?: unknown): void {
    this.reportError(filePath, new ArchiveQueueError(code, message, cause));
  }

  /** 没有日志回调或回调失败时，诊断直接写进 stderr。 */
  private reportError(filePath: string, error: ArchiveQueueError): void {
    try {
      if (this.options.onArchiveFailed) {
        const result = this.options.onArchiveFailed(filePath, error);
        if (result !== undefined) {
          void Promise.resolve(result).catch((callbackError: unknown) => {
            console.error(`${error.code} file=${filePath}; failure notification failed`, error, callbackError);
          });
        }
        return;
      }
      if (error.code === "ARCHIVE_RAW_MISSING") {
        console.warn(`${error.code} file=${filePath}`, error);
        return;
      }
      console.error(`${error.code} file=${filePath}`, error);
    } catch (callbackError) {
      console.error(`${error.code} file=${filePath}; failure notification failed`, error, callbackError);
    }
  }
}
