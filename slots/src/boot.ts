import { once } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { releaseHttpHandler } from "../../shared/http-release";
import { initializeImportEx } from "../../shared/install-import-ex";
import { createServiceLogger } from "../../shared/logger";
import { loadServiceConfig } from "../../shared/rpc/env";
import { createHttpHandlers, type SlotsRuntime } from "./http/handler";
import { createGameEntries } from "./http/games";
import { openSlots, closeSlots } from "./rpc/index";

const {
  log,
  fatal,
  close: closeLog,
} = createServiceLogger("slots", process.env.SLOTS_INSTANCE_ID ?? String(process.pid));

/** 不可恢复的进程错误立即落本机日志并退出。 */
function fail(error: unknown): never {
  fatal("[slots] fatal error", error);
  process.exit(1);
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

/** 独立启动并回收跨实例遗留的在途局。 */
async function start() {
  initializeImportEx();
  const config = loadServiceConfig("slots");
  // A development config snapshot must never enable demo play in a production process.
  const dev =
    config.env === "dev" &&
    process.env.NODE_ENV !== "production" &&
    process.env.IS_DEV !== "0" &&
    (process.env.GOGAME_ENV ?? "dev") === "dev";
  const host = dev ? "127.0.0.1" : config.server_ip;
  const port = config.server_port;
  if (!host || typeof port !== "number") throw new Error("Invalid slots server_ip or server_port");

  const services = await openSlots(config, dev, log);
  const runtime: SlotsRuntime = { log, dev, services };
  const app = express();
  app.disable("x-powered-by");
  app.use(
    releaseHttpHandler(
      "slots/src/http/handler.ts",
      !dev,
      await createHttpHandlers(runtime),
      [runtime],
      { log, exposeReleaseId: true },
    ),
  );
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, app);
  server.listen({ port, host, reusePort: !dev && process.platform === "linux" });
  await once(server, "listening");
  log.info(`[slots] listening http://${host}:${port} env=${dev ? "dev" : "prod"} release=base`);

  const recovery = createGameEntries(services);
  let sweeping: Promise<void> | undefined;
  const sweep = () => {
    sweeping ??= Promise.all(recovery.map((game) => game.sweep()))
      .then(() => {})
      .catch((error: Error) => log.error("[slots] sweep failed", new Error(error.message)))
      .finally(() => {
        sweeping = undefined;
      });
  };
  sweep();
  const timer = setInterval(sweep, 1000);
  timer.unref();
  let stopping = false;
  /** 先停止受理和扫描，等待在途请求再关闭连接。 */
  function stop() {
    if (stopping) return;
    stopping = true;
    log.info("[slots] draining requests");
    server.close(async () => {
      clearInterval(timer);
      await sweeping;
      await closeSlots(services);
      log.info("[slots] stopped");
      await closeLog();
      process.exit(0);
    });
    setTimeout(() => server.closeAllConnections(), 10000).unref();
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

await start().catch(async (error: unknown) => {
  log.error("[slots] startup failed", error);
  await closeLog();
  process.exit(1);
});
