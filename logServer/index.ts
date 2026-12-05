import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { App, us_socket_local_port, type TemplatedApp } from "uWebSockets.js";
import { maxLogRecordBytes } from "../shared/logServerStream";
import { env } from "../shared/rpc/env";
import {
  createLoggerRuntime,
  createPrettyLogFormatter,
  type LoggerRuntime,
} from "./utils/logger";
import { logDirectory } from "./logPaths";
import { claimLogDirectories } from "./directory-lock";
import { LogWriter } from "./logWriter";

type LogServerOptions = {
  /** 监听端口，测试可传 0 让系统分配。 */
  port?: number;
  /** 监听地址，默认开发态只绑本机。 */
  listenHost?: string;
  /** 固定日志文件名，实际写入 logs/main.log 和 logs/error.log。 */
  logFilePath?: string;
  /** 异常日志的基础文件名，实际写入 logs/error.log。 */
  errorLogFilePath?: string;
  /** 日志服务自身运行日志，实际写入 logs/log.log。 */
  ownLogFilePath?: string;
  maxFileSizeBytes?: number;
  /** 写盘跟不上时 Writable 里允许排队的字节上限，超过就断开客户端，默认 8M。 */
  maxPendingWriteBytes?: number;
  /** 异常副本独立排队，超过时只丢副本，默认与全量日志的字节上限相同。 */
  maxPendingErrorWriteBytes?: number;
  maxPendingArchiveBytes?: number;
  archiveShutdownTimeoutMs?: number;
  /** 落盘是否美化，默认跟随开发模式；测试要断言原始 JSON 时传 false。 */
  prettyPrint?: boolean;
  flushIntervalMs?: number;
  flushThresholdBytes?: number;
};

type LogSession = {
  connectId: string;
  /** 客户端上报的身份，用于区分日志来自哪个服务。 */
  service: string;
  instanceId?: string;
  pid: number;
};

const errorCopyWarningIntervalMs = 1000;

/** Reject the whole frame before enqueueing anything. uWS owns its ArrayBuffer until the callback returns. */
function writeMainFrame(
  writer: LogWriter,
  message: ArrayBuffer,
  remainingBytes: number,
  formatLine: ((line: string) => string) | null,
): Buffer | null {
  if (message.byteLength > remainingBytes) return null;
  const frame = Buffer.from(message); // borrowed view; safe for synchronous parsing only
  if (!formatLine) {
    writer.write(Buffer.from(frame));
    return frame;
  }

  // Format complete wire records synchronously; no pretty-stream queues can hide bytes from admission.
  let output = "";
  for (let start = 0; start < frame.length;) {
    const lf = frame.indexOf(10, start);
    const end = lf < 0 ? frame.length : lf;
    const line = frame.toString("utf8", start, end > start && frame[end - 1] === 13 ? end - 1 : end);
    const formatted = formatLine(line);
    remainingBytes -= Buffer.byteLength(formatted);
    if (remainingBytes < 0) return null;
    output += formatted;
    start = end + 1;
  }
  writer.write(output);
  return frame;
}

/** 所有进程的日志最终汇总到这一份文件。 */
export const mainLogFilePath = path.join(logDirectory, "main.log");

/** error/fatal 级别额外抄一份到这里，排查异常时不用翻全量日志。 */
export const errorLogFilePath = path.join(logDirectory, "error.log");

/** 日志服务自身的运行日志，单独一份，只保留最近一万条。 */
export const logServerLogFilePath = path.join(logDirectory, "log.log");

/**
 * pino 输出的每行固定以 `{"level":NN,` 开头，按行首前缀判断级别。
 * 只用 `"level":50` 这种子串会命中嵌套字段，把普通日志误判成异常。
 */
const errorLevelPrefixes = ['{"level":50,', '{"level":60,'];

/** 按原始 JSON 的行首挑出 error/fatal，统计丢弃时只数这些行。 */
function pickErrorLines(chunk: Buffer): string[] {
  return chunk
    .toString("utf8")
    .split("\n")
    .filter((line) =>
      errorLevelPrefixes.some((prefix) => line.startsWith(prefix)),
    );
}

/**
 * 日志服务：接收其它进程通过 WebSocket 发来的日志分片，按目标文件落盘。
 * 日志按原始字节顺序追加进 main，异常级别再额外写一份 error。
 */
export function createLogServer(options: LogServerOptions = {}) {
  const port = options.port ?? Number(process.env.LOG_SERVER_PORT ?? 9703);
  const logFilePath = options.logFilePath ?? mainLogFilePath;
  const errorFilePath = options.errorLogFilePath ?? errorLogFilePath;
  const ownLogFilePath = options.ownLogFilePath ?? logServerLogFilePath;
  const maxPendingWriteBytes =
    options.maxPendingWriteBytes ?? maxLogRecordBytes;
  const maxPendingErrorWriteBytes =
    options.maxPendingErrorWriteBytes ?? maxPendingWriteBytes;
  const prettyPrint = options.prettyPrint ?? env.isDev;
  /** 默认只绑本机，跨机收集时才用 LOG_SERVER_HOST 显式放开。 */
  const listenHost = options.listenHost ?? process.env.LOG_SERVER_HOST ?? "127.0.0.1";
  /** 自身运行日志的 logger 只在真正启动时创建，避免 import 就建文件。 */
  let ownRuntime: LoggerRuntime | null = null;
  let releaseDirectories: (() => void) | undefined;
  /** 两个写入器共用切分、归档策略和运维日志，只靠归档路径区分 main/error。 */
  const writerOptions = {
    maxFileSizeBytes: options.maxFileSizeBytes ?? (process.env.LOG_MAX_FILE_SIZE_BYTES ? Number(process.env.LOG_MAX_FILE_SIZE_BYTES) : undefined),
    flushIntervalMs: options.flushIntervalMs,
    flushThresholdBytes: options.flushThresholdBytes,
    maxPendingArchiveBytes: options.maxPendingArchiveBytes,
    archiveShutdownTimeoutMs: options.archiveShutdownTimeoutMs,
    onArchiveCreated: (archiveFilePath: string, archivedBytes: number) => {
      ownRuntime?.logger.info(
        { archiveFilePath, archivedBytes },
        `log archive compressed file=${archiveFilePath} bytes=${archivedBytes}`,
      );
    },
    onArchiveRemoved: (
      archiveFilePath: string,
      reason: "expired" | "excess",
    ) => {
      ownRuntime?.logger.info(
        { archiveFilePath, reason },
        `log archive deleted file=${archiveFilePath} reason=${reason}`,
      );
    },
    onArchiveFailed: (sourceFilePath: string, error: unknown) => {
      const errorMessage =
        error instanceof Error ? (error.stack ?? error.message) : String(error);
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      ownRuntime?.logger[code === "ARCHIVE_RAW_MISSING" ? "warn" : "error"](
        { sourceFilePath, code, error: errorMessage },
        `log archive failed file=${sourceFilePath} error=${errorMessage}`,
      );
    },
  };
  let mainWriter: LogWriter | null = null;
  let errorWriter: LogWriter | null = null;
  let formatLine: ((line: string) => string) | null = null;
  let droppedErrorCopies = 0;
  let reportedDroppedErrorCopies = 0;
  let errorCopyWarningTimer: NodeJS.Timeout | null = null;

  /** 合并一个时间窗口内丢弃的行数，停服时也补报尚未记录的增量。 */
  function reportDroppedErrorCopies(): void {
    if (errorCopyWarningTimer) {
      clearTimeout(errorCopyWarningTimer);
      errorCopyWarningTimer = null;
    }
    const droppedErrorCopiesDelta =
      droppedErrorCopies - reportedDroppedErrorCopies;
    if (droppedErrorCopiesDelta === 0) {
      return;
    }
    reportedDroppedErrorCopies = droppedErrorCopies;
    try {
      ownRuntime?.logger.warn(
        { droppedErrorCopiesDelta, droppedErrorCopies, maxPendingErrorWriteBytes },
        "log error copies dropped because the error writer cannot keep up",
      );
    } catch (error) {
      console.error(`log server could not report ${droppedErrorCopiesDelta} dropped error copies`, error);
    }
  }

  /** 入队前和写入器内丢掉的副本共用同一个计数和告警窗口。 */
  function recordDroppedErrorCopies(count: number): void {
    droppedErrorCopies += count;
    if (!errorCopyWarningTimer) {
      errorCopyWarningTimer = setTimeout(
        reportDroppedErrorCopies,
        errorCopyWarningIntervalMs,
      );
      errorCopyWarningTimer.unref();
    }
  }

  let server: TemplatedApp | null = null;
  let listenPort = 0;
  function createListener(): TemplatedApp {
    const app = App().ws("/ready", {
      open(ws) {
        ws.send(process.env.GOGAME_LOGSERVER_START_ID ?? "ready");
        ws.end(1000);
      },
    });
    return app.ws<LogSession>("/*", {
      maxPayloadLength: maxLogRecordBytes,
      upgrade(response, request, context) {
        response.upgrade<LogSession>({
          connectId: randomUUID(),
          service: request.getQuery("service") ?? "",
          instanceId: request.getQuery("instanceId") || undefined,
          pid: Number(request.getQuery("pid")) || 0,
        }, request.getHeader("sec-websocket-key"), request.getHeader("sec-websocket-protocol"),
        request.getHeader("sec-websocket-extensions"), context);
      },
      open(ws) {
        const session = ws.getUserData();
        ownRuntime?.logger.info(
          {
            connectId: session.connectId,
            clientService: session.service,
            clientInstanceId: session.instanceId,
            clientPid: session.pid,
          },
          "log client connected",
        );
      },
      close(ws, code, message) {
        const session = ws.getUserData();
        ownRuntime?.logger.info(
          {
            connectId: session.connectId,
            clientService: session.service,
            clientInstanceId: session.instanceId,
            clientPid: session.pid,
            code,
            reason: Buffer.from(message).toString(),
          },
          "log client closed",
        );
      },
      message(ws, message) {
        const session = ws.getUserData();
        try {
          if (!mainWriter || message.byteLength === 0) return;
          const bufferedBytes = mainWriter.getPendingWriteBytes();
          const chunk = writeMainFrame(mainWriter, message, maxPendingWriteBytes - bufferedBytes, formatLine);
          if (!chunk) {
            ownRuntime?.logger.warn(
              {
                connectId: session.connectId,
                clientService: session.service,
                clientInstanceId: session.instanceId,
                clientPid: session.pid,
                bufferedBytes,
              },
              "log client dropped because the writer cannot keep up",
            );
            ws.end(1013, "log server overloaded");
            return;
          }
          if (
            !errorWriter ||
            !errorLevelPrefixes.some((prefix) => chunk.includes(prefix))
          ) {
            return;
          }
          const errorLines = pickErrorLines(chunk);
          /** 同步美化，不经过会另外缓存已转换行的 pino-pretty 流。 */
          let remainingBytes =
            maxPendingErrorWriteBytes - errorWriter.getPendingWriteBytes();
          const errorCopies: string[] = [];
          for (const line of errorLines) {
            const output = formatLine ? formatLine(line) : `${line}\n`;
            remainingBytes -= Buffer.byteLength(output);
            if (remainingBytes < 0) {
              /** 整批副本不入队，主日志已经接收，不影响客户端连接。 */
              recordDroppedErrorCopies(errorLines.length);
              return;
            }
            errorCopies.push(output);
          }
          /** 整批通过限额检查后逐条写入，即使一条日志美化后占多行也只计一次。 */
          for (const output of errorCopies) {
            errorWriter.write(output);
          }
        } catch (error) {
          /** 单条日志出问题不能影响后续收包。 */
          process.stderr.write(
            `log server write failed. ${
              error instanceof Error ? error.message : String(error)
            }\n`,
          );
        }
      },
    });
  }

  let started = false;

  /** 单个目标关闭报错时继续释放其他资源；启动回滚保留原来的错误。 */
  async function cleanup(): Promise<void> {
    const steps: Array<[string, () => unknown]> = [
      ["stop websocket", () => {
        server?.close();
        server = null;
        listenPort = 0;
      }],
      ["prepare writers to close", () => {
        mainWriter?.prepareToClose();
        errorWriter?.prepareToClose();
      }],
      ["close error writer", () => errorWriter?.close()],
      ["close main writer", () => mainWriter?.close()],
      ["report dropped copies", reportDroppedErrorCopies],
      ["close own logger", () => ownRuntime?.shutdown()],
      ["release log directories", () => {
        releaseDirectories?.();
        releaseDirectories = undefined;
      }],
    ];
    for (const [operation, run] of steps) {
      try {
        await run();
      } catch (error) {
        console.error(`log server cleanup failed: ${operation}`, error);
      }
    }
    mainWriter = null;
    errorWriter = null;
    ownRuntime = null;
  }

  return {
    /** 先准备好落盘目标再开放接收端口，避免启动瞬间的日志无处可写。 */
    async start(): Promise<void> {
      if (started) {
        return;
      }
      // Lock before any writer can rotate or compact another collector's active file.
      releaseDirectories = claimLogDirectories([logFilePath, errorFilePath, ownLogFilePath]);
      try {
        ownRuntime = createLoggerRuntime({
          logNamePrefix: "logServer",
          localLogFilePath: ownLogFilePath,
        });
        mainWriter = await LogWriter.create({
          logFilePath,
          ...writerOptions,
        });
        errorWriter = await LogWriter.create({
          logFilePath: errorFilePath,
          ...writerOptions,
          onDroppedEntries: (count) => recordDroppedErrorCopies(count),
          /** error.log 内容少时持续追加，不因跨天生成 gzip；达到大小阈值仍正常归档。 */
          rotateDaily: false,
        });
        if (prettyPrint) formatLine ??= createPrettyLogFormatter();
        server = createListener();
        // libusockets LIBUS_LISTEN_EXCLUSIVE_PORT: do not share intake with another process.
        server.listen(listenHost, port, 1, (socket) => {
          if (socket) listenPort = us_socket_local_port(socket);
        });
        if (!listenPort) throw new Error(`Cannot listen on ${listenHost}:${port}`);
      } catch (error) {
        await cleanup();
        throw error;
      }

      started = true;
      ownRuntime.logger.info(
        `logServer started logFilePath=${logFilePath} errorLogFilePath=${errorFilePath} ownLogFilePath=${ownLogFilePath}`,
      );
    },
    async stop(): Promise<void> {
      if (!started) {
        return;
      }
      started = false;
      await cleanup();
    },
    /** 实际监听端口，端口传 0 时用于回读系统分配的端口。 */
    getPort(): number {
      return listenPort;
    },
    /** 当前正在写入的全量日志分片，测试用它读内容。 */
    getActiveLogFilePath(): string | null {
      return mainWriter?.getActiveFilePath() ?? null;
    },
    /** 当前正在写入的异常日志分片。 */
    getActiveErrorLogFilePath(): string | null {
      return errorWriter?.getActiveFilePath() ?? null;
    },
    /** 实例生命周期内未能落盘的异常副本条数。 */
    getDroppedErrorCopies(): number {
      return droppedErrorCopies;
    },
  };
}

/** 进程内共享的日志服务实例。 */
const logServer = createLogServer();

export async function start(): Promise<void> {
  await logServer.start();
}

export async function stop(): Promise<void> {
  await logServer.stop();
}

export async function startStandalone(): Promise<void> {
  await start();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (process.env.GOGAME_DEV_COLLECTOR === "1") {
    if (!process.connected) return stop();
    process.once("disconnect", stop);
    process.channel?.unref();
  }
  process.send?.("ready");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await startStandalone();
}
