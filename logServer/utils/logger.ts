import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { formatWithOptions } from "node:util";
import pino from "pino";
import { env } from "../../shared/rpc/env";
import { logDirectory } from "../logPaths";
import { LogWriter } from "../logWriter";
import { LogServerStream } from "../../shared/logServerStream";
import { buildPinoRoll, type PinoRollDestination } from "./pinoRoll";

const nodeRequire = createRequire(import.meta.url);
type PrettyFactory = typeof import("pino-pretty");
let prettyFactory: PrettyFactory | null = null;

/** pino-pretty 只在开发态使用，生产进程不加载它，避免多占一份模块内存。 */
function getPrettyFactory(): PrettyFactory {
  prettyFactory ??= nodeRequire("pino-pretty") as PrettyFactory;
  return prettyFactory;
}

type LoggerRuntimeOptions = {
  isDevMode: boolean;
  logLevel: string;
  logFilePath?: string;
  logNamePrefix?: string;
  /** 传具体地址表示日志发往该日志服务，传 null 强制写本地滚动文件。 */
  logServerUrl?: string | null;
  /** 传具体路径表示这份日志写固定文件，只留最近一万条、切走即删。 */
  localLogFilePath?: string;
  /** 只输出到控制台，不写文件也不发日志服务，用于日志服务这类自身已单独落盘的进程。 */
  stdoutOnly?: boolean;
};

export type LoggerRuntime = {
  logger: AppLogger;
  shutdown: () => Promise<void>;
  logFilePath: string;
  /** 刷出缓冲并等目的地真正写出，异常退出前用它保证日志不丢。 */
  flush: () => Promise<void>;
};

type LogMethodName = "trace" | "debug" | "info" | "warn" | "error" | "fatal";

type ConsoleStyleLogFn = (messageOrObject: unknown, ...args: unknown[]) => void;

export type AppLogger = Omit<pino.Logger, LogMethodName | "child"> & {
  [methodName in LogMethodName]: ConsoleStyleLogFn;
} & {
  child(bindings: Record<string, unknown>): AppLogger;
};

type ClosableStream = {
  flushSync?: () => void;
  prepareToClose?: () => void;
  end: () => void;
  closed?: boolean;
  on: (event: "close", listener: () => void) => unknown;
  once?: (event: "finish", listener: () => void) => unknown;
};

type RollFileStreamOptions = {
  baseFilePath: string;
  maxSize: string;
};

const defaultLogFilePath = path.join(logDirectory, "app.log");

/** 这组字段只在开发态控制台输出时隐藏，避免常驻元数据把重点日志内容冲淡。 */
const ignoredPrettyFields =
  "pid,hostname,service,serviceName,serviceType,gatewayServiceName,queueName,port,name";

/**
 * 落盘美化只隐藏真正冗余的主机字段。
 * main.log 是多个进程的集中日志，必须保留 service/pid 这类来源标识，
 * 否则美化之后就分不清日志出自哪个进程了。
 */
const ignoredFilePrettyFields = "hostname";

/** 每个日志分片最多 1G，超过后 pino-roll 会在同一天继续写 .2.log、.3.log。 */
const defaultLogMaxSize = "1g";

let isStdoutPipeBroken = false;
let isStdoutPipeErrorHandlerRegistered = false;
let loggerRuntime: LoggerRuntime | null = null;
let isLoggerShutdown = false;

/** 统一解析日志文件路径，让默认实例和测试实例都遵循同一条落盘规则。 */
function resolveLogFilePath(logFilePath?: string): string {
  return logFilePath && logFilePath.trim() !== ""
    ? path.resolve(logFilePath)
    : defaultLogFilePath;
}

/** 日志里的来源标识：显式前缀优先，否则用服务名，供服务端区分进程。 */
function resolveLogServiceName(logNamePrefix?: string): string {
  return sanitizeLogNamePrefix(logNamePrefix ?? process.env.SERVICE_NAME ?? "app");
}

/** 日志文件前缀最终会落到文件名里，先压成跨平台安全字符集合。 */
function sanitizeLogNamePrefix(logNamePrefix: string): string {
  const sanitized = logNamePrefix
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized || "app";
}

/** 控制台管道被关闭时继续写会抛 EPIPE，这类错误只影响屏幕输出，不影响文件日志。 */
function isBrokenPipeError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "EPIPE"
  );
}

 

/** stdout 会异步抛出断管错误，提前注册监听后只关闭控制台输出这一路。 */
function ensureStdoutPipeErrorHandler(): void {
  if (isStdoutPipeErrorHandlerRegistered) {
    return;
  }
  isStdoutPipeErrorHandlerRegistered = true;

  process.stdout.on("error", (error) => {
    if (isBrokenPipeError(error)) {
      isStdoutPipeBroken = true;
      return;
    }
    throw error;
  });
}

/** 开发调试时显式走 console API，兼容 VS Code internalConsole 默认捕获方式。 */
function createDebugConsoleDestination(): Writable {
  let isConsoleWritable = true;
  ensureStdoutPipeErrorHandler();

  return new Writable({
    write(chunk, encoding, callback) {
      if (!isConsoleWritable || isStdoutPipeBroken) {
        callback();
        return;
      }

      const message = Buffer.isBuffer(chunk)
        ? chunk.toString("utf8")
        : Buffer.from(chunk, encoding).toString("utf8");
      const output = message.endsWith("\n") ? message.slice(0, -1) : message;

      try {
        if (output !== "") {
          console.log(output);
        }
        callback();
      } catch (error) {
        if (isBrokenPipeError(error)) {
          isStdoutPipeBroken = true;
          isConsoleWritable = false;
          callback();
          return;
        }
        callback(error instanceof Error ? error : new Error(String(error)));
      }
    },
  });
}

/** 开发态保留可读性更高的 pretty 输出，非开发态继续输出原始 JSON 到标准输出。 */
function createStdoutStream(
  isDevMode: boolean,
): pino.DestinationStream {
  if (isDevMode) {
    return getPrettyFactory()({
      colorize: true,
      translateTime: "SYS:mm-dd HH:MM:ss.l",
      ignore: ignoredPrettyFields,
      singleLine: true,
      destination: createDebugConsoleDestination(),
    });
  }

  return pino.destination({
    dest: 1,
    sync: true,
  });
}

class RollFileStream extends Writable {
  private destination: PinoRollDestination | null = null;
  private readonly readyPromise: Promise<void>;
  private isClosing = false;

  constructor(options: RollFileStreamOptions) {
    super();
    mkdirSync(path.dirname(options.baseFilePath), { recursive: true });
    this.readyPromise = this.initDestination(options);
  }

  /** pino-roll 初始化是异步的，完成前 Writable 会自然按回压等待，不丢启动日志。 */
  private async initDestination(options: RollFileStreamOptions): Promise<void> {
    const destination = await buildPinoRoll({
      file: options.baseFilePath,
      frequency: "daily",
      dateFormat: "yyyy-MM-dd",
      mkdir: true,
      size: options.maxSize,
    });
    if (this.isClosing) {
      destination.end();
      return;
    }
    this.destination = destination;
    destination.on("error", (error) => {
      this.destroy(error);
    });
  }

  /** 适配 SonicBoom 的写入回压语义，确保 pino 多路流能正确等待 drain。 */
  override _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.readyPromise
      .then(() => {
        if (!this.destination) {
          callback(new Error("Log destination is closed"));
          return;
        }
        const content = Buffer.isBuffer(chunk)
          ? chunk.toString("utf8")
          : Buffer.from(chunk, encoding).toString("utf8");
        try {
          if (this.destination.write(content)) {
            callback();
            return;
          }
          this.destination.once("drain", () => callback());
        } catch (error) {
          callback(error instanceof Error ? error : new Error(String(error)));
        }
      })
      .catch((error: unknown) => {
        callback(error instanceof Error ? error : new Error(String(error)));
      });
  }

  /** 进程退出前只关闭 pino-roll 持有的文件句柄，归档压缩交给独立命令处理。 */
  override _final(callback: (error?: Error | null) => void): void {
    this.isClosing = true;
    this.readyPromise
      .then(() => {
        if (!this.destination || this.destination.closed) {
          callback();
          return;
        }
        const destination = this.destination;
        let completed = false;
        const finish = () => {
          if (completed) {
            return;
          }
          completed = true;
          callback();
        };
        destination.once("close", finish);
        destination.once("finish", finish);
        destination.end();
      })
      .catch((error: unknown) => {
        callback(error instanceof Error ? error : new Error(String(error)));
      });
  }

  /** pino fatal 等场景会同步刷盘，底层 ready 之前没有可刷的句柄就直接跳过。 */
  flushSync(): void {
    this.destination?.flushSync?.();
  }
}

/** 文件流只负责真实写盘，归档压缩由独立脚本执行，避免业务进程抢 CPU 和磁盘。 */
function createFileStream(logFilePath: string): Writable {
 
  return new RollFileStream({
    baseFilePath: logFilePath,
    maxSize: defaultLogMaxSize,
  });
}

/** Vitest fork worker 不一定注入 VITEST 环境变量，按 worker 入口补充识别，避免测试创建 app.<pid> 文件。 */
function isVitestProcess(): boolean {
  return (
    process.env.VITEST === "true" ||
    process.argv.some((argument) =>
      /[\\/]vitest[\\/]dist[\\/]workers[\\/]forks\.js$/.test(argument),
    )
  );
}

/** 单测进程统一写这个固定文件名，不再按 pid 产生一堆日志文件。 */
const testLogFilePath = path.join(logDirectory, "test.log");

/** 自身运行日志只保留最近一万条，避免长期运行无限增长。 */
const ownLogMaxEntries = 10 * 1000;


/**
 * 开发态把落盘内容美化的同时，保留底层流的刷盘与关闭能力。
 * 直接把 pino-pretty 包装流返回会丢掉底层句柄：flush 刷不到文件、
 * 关闭也不等底层写完，进程退出时最后几条日志会丢。
 */
class PrettyLogStream extends Writable {
  private readonly destination: Writable;
  private readonly prettyStream: Writable;
  /** 已交给美化流、还没转换完成的写入数，排空时要等它归零。 */
  private pendingWrites = 0;

  constructor(destination: Writable, ignoredFields: string) {
    super();
    this.destination = destination;
    this.prettyStream = getPrettyFactory()({
      colorize: false,
      /** dateformat 里 mm 是月份、MM 才是分钟。 */
      translateTime: "SYS:yyyy-mm-dd HH:MM:ss.l",
      ignore: ignoredFields,
      singleLine: true,
      destination,
    }) as unknown as Writable;
    /** 下游出错要透传，否则错误会被美化流吞掉。 */
    this.prettyStream.on("error", (error: Error) => this.destroy(error));
  }

  /** 美化流可能被下游背压挡住，先让文件写入器开始限时收尾。 */
  prepareToClose(): void {
    if (this.destination instanceof LogWriter) {
      this.destination.prepareToClose();
    }
  }

  override _write(
    chunk: Buffer,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.pendingWrites += 1;
    /** 回调交给美化流，背压沿这条链继续往上传递；同时记录未完成写入数。 */
    this.prettyStream.write(chunk, encoding, (error?: Error | null) => {
      this.pendingWrites -= 1;
      callback(error ?? undefined);
    });
  }

  override _final(callback: (error?: Error | null) => void): void {
    /** 先等底层就绪，否则启动后立刻关闭时它会因为句柄未打开而直接收尾。 */
    void this.ready()
      .then(() => {
        const destination = this.destination;
        if (destination.destroyed) {
          callback();
          return;
        }
        let finished = false;
        const finish = () => {
          if (finished) {
            return;
          }
          finished = true;
          callback();
        };
        destination.once("close", finish);
        destination.once("finish", finish);
        /** 结束美化流会向下游透传 end，再等底层句柄真正关闭。 */
        this.prettyStream.end();
      })
      .catch((error: unknown) =>
        callback(error instanceof Error ? error : new Error(String(error))),
      );
  }

  /** 底层文件打开是异步的，排空和关闭都要先等它就绪。 */
  async ready(): Promise<void> {
    const target = this.destination as Writable & {
      ready?: () => Promise<void>;
    };
    await target.ready?.();
  }

  /** 异常路径仍能同步刷到底层文件。 */
  flushSync(): void {
    const target = this.destination as Writable & { flushSync?: () => void };
    target.flushSync?.();
  }

  /** 异步排空：先等美化把已接收的写入转出去，再刷底层，否则数据还卡在转换里。 */
  async flush(timeoutMs = 1000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.pendingWrites > 0 && Date.now() < deadline) {
      await delay(5);
    }
    const target = this.destination as Writable & {
      flush?: (timeoutMs?: number) => Promise<void>;
      flushSync?: () => void;
    };
    if (target.flush) {
      await target.flush(timeoutMs);
      return;
    }
    target.flushSync?.();
  }
}

type PrettyLogStreamOptions = {
  /**
   * 自身日志（log.log、test.log、本地滚动文件）只有本进程一个来源，
   * 隐藏 pid/service 这类常驻字段更清爽；
   * 集中日志（main.log/error.log）则必须保留它们才能区分来源进程。
   */
  compact?: boolean;
};

/** 开发态把落盘内容也做成可读文本，本地排查时不用翻 JSON。 */
export function createPrettyLogStream(
  destination: Writable,
  options: PrettyLogStreamOptions = {},
): Writable {
  return new PrettyLogStream(
    destination,
    options.compact ? ignoredPrettyFields : ignoredFilePrettyFields,
  );
}

/** 集中日志按行同步美化，入队前即可按实际落盘字节限流。 */
export function createPrettyLogFormatter(): (line: string) => string {
  return getPrettyFactory().prettyFactory({
    colorize: false,
    translateTime: "SYS:yyyy-mm-dd HH:MM:ss.l",
    ignore: ignoredFilePrettyFields,
    singleLine: true,
  });
}

/** 开发态才包装美化，生产态保持原始 JSON；本地日志只有一个来源，用精简字段。 */
function wrapPrettyIfDev(
  stream: Writable,
  runtimeOptions: LoggerRuntimeOptions,
): Writable {
  return runtimeOptions.isDevMode
    ? createPrettyLogStream(stream, { compact: true })
    : stream;
}

/** 配置了日志服务就把日志发过去，否则继续写本地滚动文件。 */
function createLogDestination(
  logFilePath: string,
  runtimeOptions: LoggerRuntimeOptions,
): Writable {
  if (runtimeOptions.stdoutOnly) {
    return new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
  }
  if (runtimeOptions.localLogFilePath) {
    return wrapPrettyIfDev(
      new LogWriter({
        logFilePath: runtimeOptions.localLogFilePath,
        /** 批量保留最近一万条；字节兜底避免超长日志把截尾所需内存撑大。 */
        maxEntries: ownLogMaxEntries,
        maxFileSizeBytes: 64 * 1024 * 1024,
        dropRotatedFile: true,
        rotateDaily: false,
      }),
      runtimeOptions,
    );
  }
  const logServerUrl =
    runtimeOptions.logServerUrl === undefined
      ? process.env.LOG_SERVER_URL
      : runtimeOptions.logServerUrl;
  if (logServerUrl) {
    return new LogServerStream({
      url: logServerUrl,
      service: resolveLogServiceName(runtimeOptions.logNamePrefix),
    });
  }
  /** test.log 是本地单测临时日志：不跨天抽离，也不生成 gzip；达到 1G 时直接丢弃旧分片。 */
  if (isVitestProcess()) {
    return wrapPrettyIfDev(
      new LogWriter({
        logFilePath: testLogFilePath,
        rotateDaily: false,
        dropRotatedFile: true,
      }),
      runtimeOptions,
    );
  }
  return wrapPrettyIfDev(
    createFileStream(logFilePath),
    runtimeOptions,
  );
}

/**
 * 不同目的地的排空方式不同：文件流能同步刷盘，WebSocket 流必须等它把队列发出去。
 * 只调用同步能力的话，远程模式下的排空实际上什么也没做。
 */
async function flushStream(stream: Writable): Promise<void> {
  const target = stream as Writable & {
    flushSync?: () => void;
    flush?: (timeoutMs?: number) => Promise<void>;
  };
  try {
    /** 文件句柄可能还没打开，先等就绪再刷。 */
    const ready = (target as Writable & { ready?: () => Promise<void> }).ready;
    await ready?.call(target);
    /** 优先异步排空：美化流、WebSocket 流都需要等内部缓冲真正写出去。 */
    if (target.flush) {
      await target.flush();
      return;
    }
    target.flushSync?.();
  } catch {
    /** 排空失败不能影响调用它的异常处理流程。 */
  }
}

/** 关闭文件流前先同步刷盘，尽量避免进程退出时丢失最后几条日志。 */
async function closeStream(stream: ClosableStream): Promise<void> {
  stream.flushSync?.();
  if (stream.closed) {
    return;
  }
  stream.prepareToClose?.();
  /** 关闭回调会在底层文件描述符真正释放后触发，适合用来等待刷盘完成。 */
  const closePromise = new Promise<void>((resolve) => {
    stream.on("close", () => resolve());
    stream.once?.("finish", () => resolve());
  });
  stream.end();
  await closePromise;
}

/** 允许 log.info("message", extra) 这种接近 console.log 的调用习惯，同时不影响 pino 的结构化日志写法。 */
function normalizeLogArgs(inputArgs: unknown[]): unknown[] {
  if (inputArgs.length <= 1 || typeof inputArgs[0] !== "string") {
    return inputArgs;
  }

  return [
    formatWithOptions(
      {
        colors: false,
        depth: null,
      },
      ...inputArgs,
    ),
  ];
}

/** 用统一工厂创建 logger 实例，既服务应用默认单例，也方便测试注入独立日志路径。 */
export function createLoggerRuntime(
  partialOptions?: Partial<LoggerRuntimeOptions>,
): LoggerRuntime {
  /** 合并后的参数会补齐环境默认值，避免测试和生产初始化逻辑分叉。 */
  const runtimeOptions: LoggerRuntimeOptions = {
    isDevMode: partialOptions?.isDevMode ?? env.isDev,
    logLevel: partialOptions?.logLevel ?? process.env.LOG_LEVEL ?? "info",
    logFilePath: partialOptions?.logFilePath,
    logNamePrefix: partialOptions?.logNamePrefix,
    logServerUrl: partialOptions?.logServerUrl,
    localLogFilePath: partialOptions?.localLogFilePath,
    stdoutOnly: partialOptions?.stdoutOnly,
  };
  /** 解析后的日志路径会直接暴露给调用方，方便测试与排障快速定位文件。 */
  const logFilePath = resolveLogFilePath(runtimeOptions.logFilePath);
  /** 标准输出流继续承担控制台可见性，避免接入文件后把原有终端日志丢掉。 */
  const stdoutStream = createStdoutStream(runtimeOptions.isDevMode);
  /** 日志目的地要么是日志服务，要么是本地滚动文件，二者只保留一个。 */
  const logDestination = createLogDestination(logFilePath, runtimeOptions);
  /** 双写流会同时把日志发到控制台和日志目的地，保持本地调试与集中收集两者兼得。 */
  const multiStream = pino.multistream([
    { stream: stdoutStream },
    { stream: logDestination },
  ]);
  /** 默认 logger 继续维持现有使用方式，同时保留来源进程和 pid 便于集中日志里定位。 */
  const runtimeLogger = pino(
    {
      level: runtimeOptions.logLevel,
      base: {
        service: resolveLogServiceName(runtimeOptions.logNamePrefix),
        pid: process.pid,
      },
      serializers: {
        err: pino.stdSerializers.err,
        error: pino.stdSerializers.err,
      },
      hooks: {
        logMethod(inputArgs, method) {
          method.apply(
            this,
            normalizeLogArgs(inputArgs) as Parameters<typeof method>,
          );
        },
      },
    },
    multiStream,
  ) as unknown as AppLogger;
  let shutdownPromise: Promise<void> | null = null;

  return {
    logger: runtimeLogger,
    logFilePath,
    flush: () => flushStream(logDestination),
    shutdown: async () => {
      shutdownPromise ??= closeStream(logDestination as ClosableStream);
      await shutdownPromise;
    },
  };
}

/** 第一次真正写日志前如果入口没显式初始化，就退回默认配置，避免工具脚本丢日志。 */
function getLoggerRuntime(): LoggerRuntime {
  loggerRuntime ??= createLoggerRuntime();
  return loggerRuntime;
}

/** 顶层模块可能先创建 child logger，代理可以让它们在写入时使用入口初始化后的 runtime。 */
function createLoggerProxy(
  bindings: Record<string, unknown> = {},
): AppLogger {
  const proxyLogger = {} as AppLogger;
  let resolvedLogger: AppLogger | null = null;
  /** child logger 在第一次真实写入时绑定，避免模块顶层创建时抢先初始化文件前缀。 */
  function resolveRealLogger(): AppLogger {
    if (resolvedLogger) {
      return resolvedLogger;
    }
    resolvedLogger =
      Object.keys(bindings).length === 0
        ? getLoggerRuntime().logger
        : getLoggerRuntime().logger.child(bindings);
    return resolvedLogger;
  }

  for (const methodName of [
    "trace",
    "debug",
    "info",
    "warn",
    "error",
    "fatal",
  ] as const) {
    proxyLogger[methodName] = (messageOrObject, ...args) => {
      if (isLoggerShutdown) {
        return;
      }
      try {
        resolveRealLogger()[methodName](messageOrObject, ...args);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ERR_STREAM_WRITE_AFTER_END"
        ) {
          isLoggerShutdown = true;
          return;
        }
        throw error;
      }
    };
  }
  proxyLogger.child = (childBindings: Record<string, unknown>) =>
    createLoggerProxy({ ...bindings, ...childBindings });
  return new Proxy(proxyLogger, {
    get(target, property, receiver) {
      if (property in target) {
        return Reflect.get(target, property, receiver);
      }
      return Reflect.get(resolveRealLogger(), property, receiver);
    },
  });
}

/** 默认导出的 logger 保持原有调用方式，避免全项目调用点出现侵入式改动。 */
export const logger = createLoggerProxy();

/** 子 logger 用于补充当前调用点真正需要的上下文字段。 */
export function childLogger(bindings: Record<string, unknown> = {}) {
  return createLoggerProxy(bindings);
}

/** 入口只初始化一次；后续重复调用沿用第一次确定的日志前缀和落盘位置。 */
export function initLogger(
  partialOptions?: Partial<LoggerRuntimeOptions>,
): void {
  isLoggerShutdown = false;
  loggerRuntime ??= createLoggerRuntime(partialOptions);
}

/**
 * 异常路径排空日志：进程可能马上退出，必须等目的地真正写出。
 * 调用方应当 await 它，尤其在停掉日志服务之前。
 */
export async function flushLogger(): Promise<void> {
  await loggerRuntime?.flush();
}

/** 应用退出时统一关闭默认文件流，确保日志真正写入磁盘后再结束进程。 */
export async function shutdownLogger(): Promise<void> {
  if (!loggerRuntime) {
    return;
  }
  isLoggerShutdown = true;
  await loggerRuntime.shutdown();
}
