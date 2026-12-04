import http from "node:http";
import { initializeHotImportRuntime } from "../../shared/hotImport";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index";
import type { GameRuntime } from "../../shared/types";
function loadConfig() {
  return loadServiceConfig("match");
}

async function main() {
  initializeHotImportRuntime();
  const config = loadConfig();
  const log = console;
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
  await new Promise<void>((resolve) =>
    server.listen(config.server_port || 11040, config.server_ip || "0.0.0.0", resolve),
  );
  log.info(`[match] listening ${addr} env=${runtime.env}`);

  const shutdown = async () => {
    server.close();
    await closeRpc();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
