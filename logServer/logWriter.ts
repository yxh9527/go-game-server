import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";
import { formatLogDate } from "./utils/archiveLogs";
import { ArchiveQueue } from "./archiveQueue";

type LogWriterOptions = {
  /** 固定日志文件名，例如 logs/main.log。 */
  logFilePath: string;
  /** 单个文件超过该字节数就切走压缩，默认 1G。 */
  maxFileSizeBytes?: number;
  /** 攒批落盘间隔，默认 1 秒，避免每条日志都触发一次写盘。 */
  flushIntervalMs?: number;
  /** 攒批字节水位，达到后立刻落盘，默认 256K，防止一秒内日志暴涨堆内存。 */
  flushThresholdBytes?: number;
  /** 归档保留时长，默认 15 天。 */
  retentionMs?: number;
  /** 归档最多保留个数，默认 100 个。 */
  maxArchiveCount?: number;
  /** 待压缩原始分片的字节预算；达到上限时暂停切分并限量接收新日志。 */
  maxPendingArchiveBytes?: number;
  /** 退出时等待后台压缩的最长时间，未完成的源文件留到下次启动。 */
  archiveShutdownTimeoutMs?: number;
  /** 自身日志批量截尾前最多允许多写多少行，默认最多多一份窗口。 */
  compactSlackEntries?: number;
  /** 注入时钟，跨天判断用。 */
  now?: () => Date;
  /** 是否跨天切分，默认开启；低频 error.log 可关闭，仅按大小切分。 */
  rotateDaily?: boolean;
  /** 正常关闭后保留的条数；运行时允许积累一批再截尾。 */
  maxEntries?: number;
  /** 切走的分片直接删除，不生成 gz 归档，用于自身运行日志这类短历史。 */
  dropRotatedFile?: boolean;
  /** 压缩归档完成后的通知，用于记录归档路径和原始字节数。 */
  onArchiveCreated?: (archiveFilePath: string, archivedBytes: number) => void;
  /** gzip 归档删除完成后的通知，用于记录路径和清理原因。 */
  onArchiveRemoved?: (
    archiveFilePath: string,
    reason: "expired" | "excess",
  ) => void;
  /** 归档维护失败后的通知；通知本身失败也不能打断日志写入。 */
  onArchiveFailed?: (sourceFilePath: string, error: unknown) => void;
  /** 通知本次实际丢弃的 chunk 数；异常副本始终按每条记录提交一个 chunk。 */
  onDroppedEntries?: (count: number) => void;
};

const defaultMaxFileSizeBytes = 1024 * 1024 * 1024;
const defaultMaxPendingArchiveBytes = 4 * 1024 * 1024 * 1024;
const defaultFlushIntervalMs = 1000;
const defaultFlushThresholdBytes = 256 * 1024;
const defaultRetentionMs = 15 * 24 * 60 * 60 * 1000;
const defaultMaxArchiveCount = 100;
/** 切分失败后的最小重试间隔，避免磁盘异常时按日志吞吐形成热循环。 */
const switchRetryDelayMs = 1000;

/** 数出一段日志里有多少行，用来按条数控制文件大小。 */
function countNewlines(chunk: Buffer): number {
  let count = 0;
  let index = chunk.indexOf(10);
  while (index !== -1) {
    count += 1;
    index = chunk.indexOf(10, index + 1);
  }
  return count;
}

/** 保留文件末尾的指定条数，不把日志文件切成外部可见的分片。 */
function retainLastEntries(chunk: Buffer, maxEntries: number): Buffer {
  let newlineCount = 0;
  for (let index = chunk.length - 1; index >= 0; index -= 1) {
    if (chunk[index] !== 10) {
      continue;
    }
    newlineCount += 1;
    if (newlineCount > maxEntries) {
      return chunk.subarray(index + 1);
    }
  }
  return chunk;
}

/** 取该时刻之后的 0 点时间戳，用来判断是否已经跨天。 */
function nextMidnightMs(now: Date): number {
  const next = new Date(now.getTime());
  next.setHours(24, 0, 0, 0);
  return next.getTime();
}

/** 活动文件批量追加；切分、截尾和写入共用一个异步排空点，压缩独立执行。 */
export class LogWriter extends Writable {
  private readonly logFilePath: string;
  private readonly maxFileSizeBytes: number;
  private readonly flushIntervalMs: number;
  private readonly flushThresholdBytes: number;
  private readonly now: () => Date;
  private readonly rotateDaily: boolean;
  private readonly maxEntries: number | null;
  private readonly compactSlackEntries: number;
  private readonly onArchiveFailed: LogWriterOptions["onArchiveFailed"];
  private readonly onDroppedEntries: LogWriterOptions["onDroppedEntries"];
  private readonly archive: ArchiveQueue;
  private readonly readyPromise: Promise<void>;
  private readonly inventoryStop = Promise.withResolvers<false>();
  private inventoryWait: Promise<boolean> | undefined;
  private inventoryStopTimer: NodeJS.Timeout | undefined;
  private inventoryWaitExpired = false;
  private readonly shutdownTimeoutMs: number;
  private file: FileHandle | null = null;
  private timer: NodeJS.Timeout | null = null;
  private maintenance: Promise<void> | null = null;
  private closing: Promise<void> | null = null;
  private readonly pending: Buffer[] = [];
  private pendingBytes = 0;
  private admittedWriteBytes = 0; // 当前 _write 已计入 pending、还没从 writableLength 扣除的原始字节数。
  private fileBytes = 0;
  private hasAcceptedEntry = false;
  private entries = 0;
  private openDate: string;
  private nextMidnightAt: number;
  private retryAt = 0;
  private rollover: { filePath: string; date: string } | null = null; // 已改名但活动路径还未重开。
  private droppedChunks = 0;
  private nextDropReportAt = 0;

  constructor(options: LogWriterOptions) {
    super();
    this.logFilePath = options.logFilePath;
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? defaultMaxFileSizeBytes;
    this.flushIntervalMs = options.flushIntervalMs ?? defaultFlushIntervalMs;
    this.flushThresholdBytes = options.flushThresholdBytes ?? defaultFlushThresholdBytes;
    this.now = options.now ?? (() => new Date());
    this.rotateDaily = options.rotateDaily ?? true;
    this.maxEntries = options.maxEntries ?? null;
    this.compactSlackEntries = options.compactSlackEntries ?? Math.max(1, this.maxEntries ?? 1);
    this.onArchiveFailed = options.onArchiveFailed;
    this.onDroppedEntries = options.onDroppedEntries;
    this.shutdownTimeoutMs = options.archiveShutdownTimeoutMs ?? 1000;
    const now = this.now();
    this.openDate = formatLogDate(now);
    this.nextMidnightAt = nextMidnightMs(now);
    this.archive = new ArchiveQueue({
      logFilePath: this.logFilePath,
      retentionMs: options.retentionMs ?? defaultRetentionMs,
      maxArchiveCount: options.maxArchiveCount ?? defaultMaxArchiveCount,
      maxPendingArchiveBytes: options.maxPendingArchiveBytes ?? defaultMaxPendingArchiveBytes,
      archiveShutdownTimeoutMs: options.archiveShutdownTimeoutMs,
      dropRotatedFile: options.dropRotatedFile ?? false,
      now: this.now,
      onArchiveCreated: options.onArchiveCreated,
      onArchiveRemoved: options.onArchiveRemoved,
      onArchiveFailed: options.onArchiveFailed,
    });
    this.on("error", (error: Error) => this.reportError("stream", error));
    this.readyPromise = this.init();
    // 直接构造的 logger 可能在首次写入前初始化失败；调用者仍能从 ready() 得到原始错误。
    void this.readyPromise.catch((error: unknown) => this.reportError("open", error));
  }

  /** 活动文件就绪后才开放接收，不等待历史分片压缩。 */
  static async create(options: LogWriterOptions): Promise<LogWriter> {
    const writer = new LogWriter(options);
    await writer.readyPromise;
    return writer;
  }

  /** 等活动文件可追加，不等待后台归档。 */
  ready(): Promise<void> {
    return this.readyPromise;
  }

  /** 活动文件切分后继续使用同一路径。 */
  getActiveFilePath(): string {
    return this.logFilePath;
  }

  /** 统计 Writable 队列和写盘批次，避免重复计入正在处理的那条日志。 */
  getPendingWriteBytes(): number {
    return this.writableLength - this.admittedWriteBytes + this.pendingBytes;
  }

  /** 退出前排空 Writable 和磁盘批次；超时不会再并发发起一轮磁盘写入。 */
  async flush(timeoutMs = 1000): Promise<void> {
    const deadline = Promise.withResolvers<void>();
    const timer = setTimeout(deadline.resolve, timeoutMs);
    try {
      const drain = Promise.withResolvers<void>();
      if (this.writableEnded || this.destroyed) {
        await Promise.race([this.closing ?? Promise.resolve(), deadline.promise]);
      } else {
        this.write(Buffer.alloc(0), (error) => error ? drain.reject(error) : drain.resolve());
        await Promise.race([drain.promise, deadline.promise]);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** 在上游开始排空时为盘点设定停机期限，避免背压阻塞关闭。 */
  prepareToClose(): void {
    if (!this.inventoryStopTimer && !this.closing) {
      this.inventoryStopTimer = setTimeout(() => this.inventoryStop.resolve(false), this.shutdownTimeoutMs);
    }
  }

  /** 等已进入 Writable 的日志与活动文件收尾，后台 gzip 只等待有限时间。 */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    const closed = once(this, "close");
    this.prepareToClose();
    this.end();
    await closed;
  }

  /** 异步排空或切分期间保留 Writable 背压，而不是重复提交磁盘写入。 */
  override _write(
    chunk: Buffer,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    void this.writeEntry(chunk).then(
      () => {
        this.admittedWriteBytes = 0;
        callback();
      },
      (error: unknown) => {
        this.admittedWriteBytes = 0;
        callback(error instanceof Error ? error : new Error(String(error)));
      },
    );
  }

  /** 正常退出时刷完缓冲并做最后一次条数截尾。 */
  override _final(callback: (error?: Error | null) => void): void {
    void this.finish().then(() => callback(), callback);
  }

  /** 异常销毁也要关闭文件和后台定时器。 */
  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.inventoryStop.resolve(false);
    void this.finish().then(() => callback(error), (closeError: Error) => callback(error ?? closeError));
  }

  /** 接管已有文件并启动周期性排空和独立归档。 */
  private async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.logFilePath), { recursive: true });
    const file = await fs.open(this.logFilePath, "a");
    try {
      const info = await file.stat();
      this.fileBytes = info.size;
      if (info.size > 0) {
        this.openDate = formatLogDate(info.mtime);
        this.nextMidnightAt = nextMidnightMs(info.mtime);
        if (this.maxEntries !== null && info.size < this.maxFileSizeBytes) {
          for await (const chunk of createReadStream(this.logFilePath)) {
            this.entries += countNewlines(chunk as Buffer);
          }
        }
      }
    } catch (error) {
      await file.close();
      throw error;
    }
    this.file = file;
    this.archive.start();
    this.timer = setInterval(() => {
      void this.maintain();
    }, this.flushIntervalMs).unref();
  }

  /** 保留一批待写数据供下次重试；活动文件或待写批次满时不继续堆积。 */
  private async writeEntry(chunk: Buffer): Promise<void> {
    await this.readyPromise;
    await this.maintenance;
    if (this.destroyed) {
      return;
    }
    if (chunk.length === 0) {
      await this.maintain(true);
      return;
    }
    if (
      this.rollover || this.crossedMidnight() ||
      (this.hasAcceptedEntry && this.fileBytes >= this.maxFileSizeBytes)
    ) {
      if (!this.rollover && this.fileBytes > 0) {
        // 失败后等后台退避重试，让 Writable 背压保留尚未处理的日志。
        this.inventoryWait ??= Promise.race([this.archive.waitForInventory(), this.inventoryStop.promise]);
        const inventoried = await this.inventoryWait;
        if (!inventoried) {
          if (!this.destroyed && !this.inventoryWaitExpired) {
            this.inventoryWaitExpired = true;
            this.reportError("shutdown", new Error("archive inventory did not finish before shutdown"));
          }
          this.dropEntry();
          return;
        }
        await this.maintenance; // 盘点完成前启动的维护可能已跳过轮转，重新按已知预算判断。
        if (this.destroyed) {
          this.dropEntry();
          return;
        }
      }
      await this.maintain();
      if (this.rollover || this.crossedMidnight() || this.fileBytes >= this.maxFileSizeBytes) {
        this.dropEntry();
        return;
      }
    }
    if (this.pendingBytes >= this.flushThresholdBytes) {
      await this.maintain();
      if (this.pendingBytes >= this.flushThresholdBytes) {
        this.dropEntry();
        return;
      }
    }
    this.pending.push(chunk);
    this.admittedWriteBytes = chunk.length;
    this.pendingBytes += chunk.length;
    this.fileBytes += chunk.length;
    this.hasAcceptedEntry = true;
    if (this.maxEntries !== null) {
      this.entries += countNewlines(chunk);
    }
    if (this.pendingBytes >= this.flushThresholdBytes || this.shouldRotate() || this.shouldCompact()) {
      await this.maintain();
    }
  }

  /** 周期刷盘、主动排空、跨天与切分共用一条磁盘维护任务。 */
  private maintain(force = false, forceCompact = false): Promise<void> {
    if (this.maintenance) {
      return this.maintenance;
    }
    if (!this.file || (!force && Date.now() < this.retryAt)) {
      return Promise.resolve();
    }
    this.maintenance = this.runMaintenance(forceCompact)
      .catch((error: unknown) => {
        this.retryAt = Date.now() + switchRetryDelayMs;
        this.reportMaintenanceFailure(error);
      })
      .finally(() => { this.maintenance = null; });
    return this.maintenance;
  }

  /** 只有待写批次全部追加成功后，才允许移动或替换文件。 */
  private async runMaintenance(forceCompact: boolean): Promise<void> {
    await this.flushPending();
    if (
      this.rollover ||
      (this.shouldRotate() && (this.fileBytes === 0 || this.archive.canRotate(this.fileBytes)))
    ) {
      await this.switchFile();
    }
    if (!this.shouldRotate() && this.shouldCompact(forceCompact)) {
      await this.compactFile();
    }
    this.retryAt = 0;
    if (this.fileBytes < this.maxFileSizeBytes && !this.rollover && !this.crossedMidnight()) {
      this.reportDrops();
    }
  }

  /** 普通刷盘遵守批量阈值，关闭时才强制收回到保留条数。 */
  private shouldCompact(force = false): boolean {
    return this.maxEntries !== null && this.entries > this.maxEntries &&
      (force || this.entries >= this.maxEntries + this.compactSlackEntries);
  }

  /** 处理短写；ENOSPC 等错误只保留尚未写入的部分，恢复时不重复追加。 */
  private async flushPending(): Promise<void> {
    const file = this.file;
    if (!file || this.pendingBytes === 0) {
      return;
    }
    let index = 0;
    try {
      while (index < this.pending.length) {
        const chunks = index === 0 && this.pending.length <= 1024
          ? this.pending
          : this.pending.slice(index, index + 1024);
        let { bytesWritten } = await file.writev(chunks);
        if (bytesWritten <= 0) {
          throw new Error("log write made no progress");
        }
        this.pendingBytes -= bytesWritten;
        while (bytesWritten >= this.pending[index].length) {
          bytesWritten -= this.pending[index++].length;
          if (bytesWritten === 0) {
            break;
          }
        }
        if (bytesWritten > 0) {
          this.pending[index] = this.pending[index].subarray(bytesWritten);
        }
      }
    } finally {
      this.pending.splice(0, index);
    }
  }

  /** 达到文件上限或跨天时切分，重开失败则继续推进同一次切分。 */
  private shouldRotate(): boolean {
    return this.rollover !== null || this.fileBytes >= this.maxFileSizeBytes || this.crossedMidnight();
  }

  /** 已跨天且旧文件还未切走时，不把当天日志混入旧日期。 */
  private crossedMidnight(): boolean {
    return this.rotateDaily && this.now().getTime() >= this.nextMidnightAt;
  }

  /** 改名后保留旧句柄和切分状态，直到同名活动文件重新打开成功。 */
  private async switchFile(): Promise<void> {
    const previous = this.file;
    if (!previous) {
      return;
    }
    if (!this.rollover && this.fileBytes > 0) {
      const filePath = `${this.logFilePath}.rotating-${process.pid}-${Date.now()}-${randomUUID()}`;
      await fs.rename(this.logFilePath, filePath);
      this.rollover = { filePath, date: this.openDate };
    }
    if (this.rollover) {
      const next = await fs.open(this.logFilePath, "a");
      this.file = next;
      const { filePath, date } = this.rollover;
      this.rollover = null;
      await previous.close().catch((error: unknown) => this.reportError("close rotated file", error));
      this.archive.enqueue(filePath, date, this.fileBytes);
      this.fileBytes = 0;
      this.hasAcceptedEntry = false;
      this.entries = 0;
    }
    const now = this.now();
    this.openDate = formatLogDate(now);
    this.nextMidnightAt = nextMidnightMs(now);
  }

  /** 把超过窗口的日志批量截尾；新文件先打开再替换，不会把写入留在已移除的 inode。 */
  private async compactFile(): Promise<void> {
    const previous = this.file;
    if (!previous || this.maxEntries === null) {
      return;
    }
    const info = await previous.stat();
    if (info.size >= this.maxFileSizeBytes) {
      this.fileBytes = info.size;
      return;
    }
    const retained = retainLastEntries(await fs.readFile(this.logFilePath), this.maxEntries);
    const temp = `${this.logFilePath}.compacting-${process.pid}-${randomUUID()}`;
    let next: FileHandle | null = null;
    try {
      next = await fs.open(temp, "ax", info.mode & 0o777);
      await next.writeFile(retained);
      await fs.rename(temp, this.logFilePath);
      this.file = next;
      next = null;
      this.fileBytes = retained.length;
      this.entries = countNewlines(retained);
      await previous.close().catch((error: unknown) => this.reportError("close compacted file", error));
    } finally {
      if (next) {
        await next.close().catch((error: unknown) => this.reportError("close temporary file", error));
        await fs.rm(temp, { force: true }).catch((error: unknown) => this.reportError("remove temporary file", error));
      }
    }
  }

  /** 立即停定时器；活动文件与后台归档分别收尾。 */
  private finish(): Promise<void> {
    this.closing ??= (async () => {
      clearTimeout(this.inventoryStopTimer);
      await this.readyPromise.catch(() => {});
      clearInterval(this.timer ?? undefined);
      this.timer = null;
      try {
        await this.maintenance;
        await this.maintain(true, true);
      } finally {
        const archiveClosed = this.archive.close();
        try {
          await this.file?.close();
        } finally {
          this.file = null;
          if (this.pendingBytes > 0) {
            process.stderr.write(`log writer closing with ${this.pendingBytes} unwritten bytes file=${this.logFilePath}\n`);
            this.dropEntry(this.pending.length);
            this.pending.length = 0;
            this.pendingBytes = 0;
          }
          this.reportDrops();
          await archiveClosed;
        }
      }
    })();
    return this.closing;
  }

  /** 持续过载时合并丢弃告警，避免告警本身放大磁盘压力。 */
  private dropEntry(count = 1): void {
    this.droppedChunks += count;
    try {
      const result = this.onDroppedEntries?.(count);
      if (result !== undefined) {
        void Promise.resolve(result).catch((error: unknown) => this.reportError("drop callback", error));
      }
    } catch (error) {
      this.reportError("drop callback", error);
    }
    if (Date.now() >= this.nextDropReportAt) {
      this.reportDrops();
      this.nextDropReportAt = Date.now() + 1000;
    }
  }

  /** 输出本轮丢弃数量和归档积压，便于区分写盘错误和归档限额。 */
  private reportDrops(): void {
    if (this.droppedChunks === 0) {
      return;
    }
    const { pendingBytes, oldestAt } = this.archive.getBacklog();
    process.stderr.write(`log writer dropped ${this.droppedChunks} chunks file=${this.logFilePath} pendingArchiveBytes=${pendingBytes} oldestArchiveAt=${oldestAt}\n`);
    this.droppedChunks = 0;
  }

  /** 告警回调出错不能覆盖原始失败，也不能打断下次重试。 */
  private reportMaintenanceFailure(error: unknown): void {
    try {
      const result = this.onArchiveFailed?.(this.logFilePath, error);
      if (result !== undefined) {
        void Promise.resolve(result).catch((callbackError: unknown) => this.reportError("failure callback", callbackError));
      }
    } catch (callbackError) {
      this.reportError("failure callback", callbackError);
    }
    this.reportError("flush or rotate", error);
  }

  /** 写盘告警单独走 stderr，避免依赖可能已失败的日志文件。 */
  private reportError(operation: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`log writer ${operation} failed file=${this.logFilePath}. ${message}\n`);
  }
}
