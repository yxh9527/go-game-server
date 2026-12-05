import { writeFileSync } from "node:fs";
import { finished } from "node:stream/promises";
import { format } from "node:util";
import { LogServerStream } from "./logServerStream";

export type ServiceLogger = Pick<Console, "log" | "info" | "debug" | "warn" | "error">;

const severityLevels: Record<keyof ServiceLogger, number> = {
  log: 30,
  info: 30,
  debug: 20,
  warn: 40,
  error: 50,
};

function resolveLogServerUrl() {
  return process.env.LOG_SERVER_URL || `ws://127.0.0.1:${process.env.LOG_SERVER_PORT || "9703"}`;
}

export interface ServiceLogSink {
  log: ServiceLogger;
  fatal(...args: unknown[]): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

/** Create a console-compatible service logger that remains visible locally and streams to logServer. */
export function createServiceLogger(service: string, instanceId?: string): ServiceLogSink {
  const stream = new LogServerStream({
    url: resolveLogServerUrl(),
    service,
    instanceId,
    mirrorUnsentToStderr: false,
  });
  const write = (severity: keyof ServiceLogger, args: unknown[], immediateExit = false) => {
    let msg: string | undefined;
    if (immediateExit) {
      // PM2 can pipe stderr; console.error can leave bytes queued at process.exit().
      msg = format(...args);
      try {
        writeFileSync(2, `${msg}\n`);
      } catch {
        // A closed stderr must not suppress this record or the remaining room diagnostics.
      }
    } else {
      console[severity](...args);
    }
    if (stream.writableEnded) return;
    stream.write(`${JSON.stringify({
      level: severityLevels[severity],
      time: Date.now(),
      service,
      instanceId,
      pid: process.pid,
      severity,
      msg: msg ?? format(...args),
    })}\n`);
  };
  const log: ServiceLogger = {
    log: (...args) => write("log", args),
    info: (...args) => write("info", args),
    debug: (...args) => write("debug", args),
    warn: (...args) => write("warn", args),
    error: (...args) => write("error", args),
  };

  let closing: Promise<void> | undefined;
  return {
    log,
    fatal: (...args: unknown[]) => write("error", args, true),
    flush: () => stream.flush(),
    close() {
      if (!closing) {
        closing = finished(stream, { cleanup: true });
        stream.end();
      }
      return closing;
    },
  };
}
