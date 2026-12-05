import { once } from "node:events";
import { createServiceLogger } from "../../shared/logger";
import http from "node:http";
import { initializeImportEx } from "../../shared/install-import-ex";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index";
import type { GameRuntime } from "../../shared/types";

const { log, close: closeLog } = createServiceLogger("match");

function loadConfig() {
  return loadServiceConfig("match");
}

async function main() {
  initializeImportEx();
  const config = loadConfig();
  const rpc = await initRpc(config, log);
  const runtime: GameRuntime = {
    config,
    log,
    rpc,
    store: rpc.lobby,
    bus: rpc.bus,
    env: env.isDev ? "dev" : "prod",
  };

  // Initialize RPC and environment before loading the application.
  const { createApp } = await import("./create-app");
  const server = http.createServer(await createApp(runtime));
  const addr = `${config.server_ip || "0.0.0.0"}:${config.server_port || 11040}`;
  server.listen(config.server_port || 11040, config.server_ip || "0.0.0.0");
  await once(server, "listening");
  log.info(`[match] listening ${addr} env=${runtime.env}`);

  const shutdown = async () => {
    server.close();
    await closeRpc().catch(fail);
    await closeLog();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function fail(err: unknown) {
  log.error(err);
  await closeLog();
  process.exit(1);
}

main().catch(fail);
