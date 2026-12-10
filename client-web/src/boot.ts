import { once } from "node:events";
import { createServiceLogger } from "../../shared/logger";
import http from "node:http";
import cluster from "node:cluster";
import { availableParallelism } from "node:os";
import { initializeImportEx } from "../../shared/install-import-ex";
import { loadEnv, loadServiceConfig } from "../../shared/rpc/env";
import type { ClientServiceConfig, ClientShutdownMessage } from "./types";

const { log, close: closeLog } = createServiceLogger("client-web");

async function exit(code: number) {
  await closeLog();
  process.exit(code);
}

function loadConfig(): ClientServiceConfig {
  return loadServiceConfig("client-web");
}

function workerCount(config: ClientServiceConfig): number {
  const value = config.client_web_workers ?? "auto";
  if (value === "auto") return Math.min(4, availableParallelism());
  const count =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 64) {
    throw new Error("client_web_workers must be auto or an integer from 1 to 64");
  }
  return count;
}

function startCluster(count: number) {
  // Explicit round-robin also applies on Windows, where the default differs.
  cluster.schedulingPolicy = cluster.SCHED_RR;
  let stopping = false,
    exitCode = 0,
    shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  function finish() {
    if (!stopping || Object.keys(cluster.workers!).length) return;
    clearTimeout(shutdownTimer);
    void exit(exitCode);
  }
  function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    exitCode = code;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const worker of Object.values(cluster.workers!)) {
      if (worker!.isConnected()) worker!.send({ type: "client-web:shutdown" }, () => {});
      else worker!.kill();
    }
    shutdownTimer = setTimeout(() => {
      for (const worker of Object.values(cluster.workers!)) worker!.kill("SIGKILL");
    }, 12000);
    shutdownTimer.unref();
    finish();
  }
  function fork(slot: number, failures = 0) {
    const started = Date.now();
    const worker = cluster.fork();
    log.log(`[client-web] worker starting slot=${slot} pid=${worker.process.pid}`);
    worker.on("error", (error) =>
      log.error(`[client-web] worker pid=${worker.process.pid}`, error.message),
    );
    worker.on("listening", (address) => {
      log.log(
        `[client-web] worker ready slot=${slot} pid=${worker.process.pid} port=${address.port}`,
      );
    });
    worker.on("exit", (code, signal) => {
      if (stopping) {
        finish();
        return;
      }
      const nextFailures = Date.now() - started > 30000 ? 1 : failures + 1;
      log.error(
        `[client-web] worker exited slot=${slot} pid=${worker.process.pid} code=${code} signal=${signal}`,
      );
      if (nextFailures >= 5) {
        log.error(
          "[client-web] repeated worker failures; stopping cluster (check port, config and startup errors)",
        );
        shutdown(1);
        return;
      }
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          if (!stopping) fork(slot, nextFailures);
        },
        Math.min(500 * 2 ** (nextFailures - 1), 5000),
      );
      timers.add(timer);
    });
  }
  process.on("SIGINT", () => shutdown());
  process.on("SIGTERM", () => shutdown());
  process.on("message", (rawMessage: unknown) => {
    const message = rawMessage as ClientShutdownMessage;
    if (message?.type === "client-web:shutdown") shutdown();
  });
  process.on("disconnect", () => shutdown());
  log.log(
    `[client-web] primary pid=${process.pid} workers=${count}; all workers share one listening port`,
  );
  for (let slot = 1; slot <= count; slot++) fork(slot);
}

async function main(config: ClientServiceConfig) {
  loadEnv(config);
  // Load the application after its development environment has been selected.
  const { createClientApp } = await import("./app");
  const app = createClientApp(log);

  const port = config.client_web_port || 4000;
  const host = config.server_ip || "0.0.0.0";
  const server = http.createServer(app);
  server.listen(port, host);
  await once(server, "listening");
  log.info(`[client-web] listening http://${host}:${port}`);
  log.info(`[client-web] open http://localhost:${port}/`);

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    // Drain active HTTP requests before exit.
    server.close(() => void exit(0));
    setTimeout(() => server.closeAllConnections(), 10000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("message", (rawMessage: unknown) => {
    const message = rawMessage as ClientShutdownMessage;
    if (message?.type === "client-web:shutdown") shutdown();
  });
  if (cluster.isWorker) process.on("disconnect", shutdown);
}

async function start() {
  initializeImportEx();
  const config = loadConfig();
  const count = workerCount(config);
  if (cluster.isPrimary && count > 1) startCluster(count);
  else await main(config);
}

start().catch((err: unknown) => {
  log.error(err);
  return exit(1);
});
