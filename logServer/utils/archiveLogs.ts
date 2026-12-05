import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

type CompressLogFileOptions = {
  /** 归档日期，形如 2026-09-17，通常取被切走文件所属的日期。 */
  date: string;
  /** 归档文件名前缀，例如 main，显式传入避免从切分后的临时名误推。 */
  archiveBaseName: string;
  /** 当天序号，被占用时会顺延。 */
  index?: number;
  /** 归档输出目录，默认与源文件同目录。 */
  archiveDirectory?: string;
  signal?: AbortSignal;
  /** false 时调用方先删除源文件，再删除提交凭据。 */
  removeSource?: boolean;
  /** 启动恢复共用一次目录扫描；普通调用仅在遇到旧凭据时读取目录。 */
  publishedArchives?: PublishedArchiveIndex;
};

export type CompressLogFileResult = {
  archiveFilePath: string;
  /** 实际使用的当天序号，调用方记住它可以在同一天继续递增。 */
  index: number;
  archivedBytes: number;
  receiptFilePath?: string;
};

type RemoveExcessArchivesOptions = {
  /** 保留时长，默认 15 天。 */
  retentionMs?: number;
  /** 最多保留个数，默认 100 个。 */
  maxArchiveCount?: number;
  now?: Date;
  /** 删除归档后通知调用方记录路径和删除原因。 */
  onRemoved?: (filePath: string, reason: "expired" | "excess") => void;
  /** 删除归档失败后上报实际文件路径。 */
  onRemoveFailed?: (filePath: string, error: unknown) => void;
  signal?: AbortSignal;
  /** 队列的分片凭据还在时，不删除其指向的正式归档。 */
  pendingReceiptSourcePrefix?: string;
  /** 盘点后尚未发布新的归档时，可复用同一次目录列表。 */
  names?: string[];
};

type RemoveExcessArchivesResult = {
  removedExpiredCount: number;
  removedExcessCount: number;
};

type PublishedArchive = { archiveFilePath: string; index: number };
export type PublishedArchiveIndex = ReadonlyMap<string, PublishedArchive>;

const dayMs = 24 * 60 * 60 * 1000;
const defaultRetentionMs = 15 * dayMs;
const defaultMaxArchiveCount = 100;
const receiptMarker = ".archive-receipt-";

function receiptPrefix(sourceDirectory: string, archiveBaseName: string): string {
  const owner = createHash("sha256")
    .update(path.resolve(sourceDirectory))
    .update("\0")
    .update(archiveBaseName)
    .digest("hex");
  return `${receiptMarker}${owner}-`;
}

function archivePattern(archiveBaseName: string): RegExp {
  return new RegExp(
    `^${archiveBaseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d{4}-\\d{2}-\\d{2}\\.(\\d+)\\.log\\.gz$`,
  );
}

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

async function fileInfo(filePath: string): Promise<BigIntStats | undefined> {
  try {
    return await fs.lstat(filePath, { bigint: true });
  } catch (error) {
    if (!hasCode(error, "ENOENT")) {
      throw error;
    }
  }
}

/** 归档日期按本机时区取年月日。 */
export function formatLogDate(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 压缩文件名只保留日期和当天序号，不带 pid。 */
export function buildArchiveFilePath(
  directory: string,
  archiveBaseName: string,
  date: string,
  index: number,
): string {
  return path.join(directory, `${archiveBaseName}.${date}.${index}.log.gz`);
}

/**
 * gzip 完成后先为该原始分片建立硬链接凭据，再以不覆盖的方式发布标准归档名。
 * 恢复只认同一 inode，且不依赖重启后从 mtime 算出的日期。
 * 每个不可变、路径不复用的原始分片由一个工作器处理；保证进程中断恢复，不保证断电或外部改动。
 */
export async function compressLogFileIntoArchive(
  sourceFilePath: string,
  options: CompressLogFileOptions,
): Promise<CompressLogFileResult> {
  const { signal } = options;
  signal?.throwIfAborted();
  const archiveDirectory =
    options.archiveDirectory ?? path.dirname(sourceFilePath);
  const archivedBytes = (await fs.stat(sourceFilePath)).size;
  const receiptFilePath = path.join(
    archiveDirectory,
    receiptPrefix(path.dirname(sourceFilePath), options.archiveBaseName) + path.basename(sourceFilePath),
  );

  let index = Math.max(Math.floor(options.index ?? 1), 1);
  let archiveFilePath = buildArchiveFilePath(archiveDirectory, options.archiveBaseName, options.date, index);
  const receipt = await fileInfo(receiptFilePath);
  let published: PublishedArchive | undefined;
  if (receipt) {
    if (!receipt.isFile()) {
      throw new Error(`Archive receipt is not a regular file: ${receiptFilePath}`);
    }
    if (receipt.nlink > 1n) {
      const archives = options.publishedArchives ?? await indexPublishedArchives(
        archiveDirectory, options.archiveBaseName, await fs.readdir(archiveDirectory), signal,
      );
      const match = archives.get(`${receipt.dev}:${receipt.ino}`);
      if (match) {
        // 盘点后正式归档可能被外部移走；再次确认存在才允许清理原片。
        const info = await fileInfo(match.archiveFilePath);
        if (info?.isFile() && info.dev === receipt.dev && info.ino === receipt.ino) {
          published = match;
        }
      }
    }
  } else {
    await stageGzip(sourceFilePath, receiptFilePath, archiveFilePath, signal);
  }

  while (!published) {
    signal?.throwIfAborted();
    try {
      await fs.link(receiptFilePath, archiveFilePath);
      published = { archiveFilePath, index };
    } catch (error) {
      if (!hasCode(error, "EEXIST")) {
        throw error;
      }
      index += 1;
      archiveFilePath = buildArchiveFilePath(archiveDirectory, options.archiveBaseName, options.date, index);
    }
  }

  if (options.removeSource === false) {
    return { ...published, archivedBytes, receiptFilePath };
  }
  signal?.throwIfAborted();
  await fs.rm(sourceFilePath, { force: true });
  await fs.rm(receiptFilePath, { force: true });
  return { ...published, archivedBytes };
}

async function stageGzip(
  sourceFilePath: string,
  receiptFilePath: string,
  archiveFilePath: string,
  signal?: AbortSignal,
): Promise<void> {
  for (;;) {
    signal?.throwIfAborted();
    const pendingFilePath = `${archiveFilePath}.tmp-${process.pid}-${randomUUID()}`;
    const pendingFile = await fs.open(pendingFilePath, "wx").catch((error: unknown) => {
      if (!hasCode(error, "EEXIST")) {
        throw error;
      }
    });
    if (!pendingFile) {
      continue;
    }

    try {
      await pipeline(
        createReadStream(sourceFilePath),
        createGzip(),
        pendingFile.createWriteStream(),
        { signal },
      );
      signal?.throwIfAborted();
      await fs.link(pendingFilePath, receiptFilePath);
    } catch (error) {
      try {
        await pendingFile.close();
        await fs.rm(pendingFilePath, { force: true });
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `Could not clean up ${pendingFilePath}`);
      }
      throw error;
    }
    await fs.rm(pendingFilePath, { force: true });
    return;
  }
}

/** 一次遍历为有硬链接的正式归档建索引，恢复时按设备和 inode 对照。 */
async function indexPublishedArchives(
  directory: string,
  archiveBaseName: string,
  names: string[],
  signal?: AbortSignal,
): Promise<Map<string, PublishedArchive>> {
  const archives = new Map<string, PublishedArchive>();
  const pattern = archivePattern(archiveBaseName);
  for (const name of names) {
    signal?.throwIfAborted();
    const match = pattern.exec(name);
    if (!match) {
      continue;
    }
    const archiveFilePath = path.join(directory, name);
    const info = await fileInfo(archiveFilePath);
    if (info?.isFile() && info.nlink > 1n) {
      archives.set(`${info.dev}:${info.ino}`, { archiveFilePath, index: Number(match[1]) });
    }
  }
  return archives;
}

/** 有同一 inode 的正式归档才清凭据；否则凭据可能是唯一完整的 gzip。 */
export async function removeOrphanArchiveReceipts(
  directory: string,
  archiveBaseName: string,
  rotatedPrefix: string,
  names: string[],
  signal: AbortSignal,
  onFailure: (filePath: string, error: unknown) => void,
): Promise<PublishedArchiveIndex | undefined> {
  const prefix = receiptPrefix(directory, archiveBaseName);
  const rotatedReceiptPrefix = prefix + rotatedPrefix;
  const receipts = names.filter((name) => name.startsWith(rotatedReceiptPrefix));
  if (receipts.length === 0 || signal.aborted) {
    return;
  }
  let archives: Map<string, PublishedArchive>;
  try {
    archives = await indexPublishedArchives(directory, archiveBaseName, names, signal);
  } catch (error) {
    if (!signal.aborted) {
      onFailure(directory, error);
    }
    return;
  }
  for (const name of receipts) {
    if (signal.aborted) {
      return;
    }
    const receiptFilePath = path.join(directory, name);
    try {
      const receipt = await fileInfo(receiptFilePath);
      const sourceFilePath = path.join(directory, name.slice(prefix.length));
      if (!receipt?.isFile() || await fileInfo(sourceFilePath)) {
        continue;
      }
      if (archives.has(`${receipt.dev}:${receipt.ino}`) && !signal.aborted) {
        await fs.rm(receiptFilePath, { force: true });
      }
    } catch (error) {
      if (!signal.aborted) {
        onFailure(receiptFilePath, error);
      }
    }
  }
  return archives;
}

/**
 * 清理归档：先删超过保留期的，再按最旧优先砍到数量上限。
 * 只匹配当前前缀的归档名，不碰正在写的日志。
 */
export async function removeExcessArchives(
  directory: string,
  archiveBaseName: string,
  options: RemoveExcessArchivesOptions = {},
): Promise<RemoveExcessArchivesResult> {
  const nowMs = (options.now ?? new Date()).getTime();
  const retentionMs = options.retentionMs ?? defaultRetentionMs;
  const maxArchiveCount = options.maxArchiveCount ?? defaultMaxArchiveCount;
  const result: RemoveExcessArchivesResult = {
    removedExpiredCount: 0,
    removedExcessCount: 0,
  };

  /** 通知回调不能反向打断归档清理。 */
  const notifyRemoved = (
    filePath: string,
    reason: "expired" | "excess",
  ): void => {
    try {
      options.onRemoved?.(filePath, reason);
    } catch (error) {
      process.stderr.write(
        `log archive removed callback failed file=${filePath}. ${
          error instanceof Error ? (error.stack ?? error.message) : String(error)
        }\n`,
      );
    }
  };
  /** 删除失败通知也必须隔离，避免监控代码影响清理循环。 */
  const notifyRemoveFailed = (filePath: string, error: unknown): void => {
    try {
      options.onRemoveFailed?.(filePath, error);
    } catch (callbackError) {
      process.stderr.write(
        `log archive remove failure callback failed file=${filePath}. ${
          callbackError instanceof Error
            ? (callbackError.stack ?? callbackError.message)
            : String(callbackError)
        }\n`,
      );
    }
  };

  let fileNames: string[];
  options.signal?.throwIfAborted();
  try {
    fileNames = options.names ?? await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      notifyRemoveFailed(directory, error);
    }
    return result;
  }

  /** 归档名形如 main.2026-09-17.1.log.gz。 */
  const pattern = archivePattern(archiveBaseName);
  const archives: Array<{ filePath: string; mtimeMs: number }> = [];
  const pendingInodes = new Set<string>();
  if (options.pendingReceiptSourcePrefix) {
    const prefix = receiptPrefix(directory, archiveBaseName) + options.pendingReceiptSourcePrefix;
    for (const name of fileNames) {
      options.signal?.throwIfAborted();
      if (!name.startsWith(prefix)) {
        continue;
      }
      const receiptFilePath = path.join(directory, name);
      try {
        const receipt = await fileInfo(receiptFilePath);
        if (receipt?.isFile() && receipt.nlink > 1n) {
          pendingInodes.add(`${receipt.dev}:${receipt.ino}`);
        }
      } catch (error) {
        // 无法验证凭据时，本轮不删除可能仍在提交中的归档。
        notifyRemoveFailed(receiptFilePath, error);
        return result;
      }
    }
  }
  let protectedCount = 0;
  for (const fileName of fileNames) {
    options.signal?.throwIfAborted();
    if (!pattern.test(fileName)) {
      continue;
    }
    const filePath = path.join(directory, fileName);
    let fileStat;
    try {
      fileStat = await fs.stat(filePath, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        notifyRemoveFailed(filePath, error);
      }
      continue;
    }
    const mtimeMs = Number(fileStat.mtimeNs) / 1_000_000;
    const expired = nowMs - mtimeMs > retentionMs;
    if (fileStat.nlink > 1n && pendingInodes.has(`${fileStat.dev}:${fileStat.ino}`)) {
      if (!expired) {
        protectedCount += 1;
      }
      continue;
    }
    if (expired) {
      options.signal?.throwIfAborted();
      try {
        await fs.rm(filePath, { force: true });
      } catch (error) {
        notifyRemoveFailed(filePath, error);
        continue;
      }
      notifyRemoved(filePath, "expired");
      result.removedExpiredCount += 1;
      continue;
    }
    archives.push({ filePath, mtimeMs });
  }

  archives.sort((left, right) => left.mtimeMs - right.mtimeMs);
  for (const archive of archives.slice(
    0,
    Math.max(archives.length + protectedCount - maxArchiveCount, 0),
  )) {
    options.signal?.throwIfAborted();
    try {
      await fs.rm(archive.filePath, { force: true });
    } catch (error) {
      notifyRemoveFailed(archive.filePath, error);
      continue;
    }
    notifyRemoved(archive.filePath, "excess");
    result.removedExcessCount += 1;
  }

  return result;
}
