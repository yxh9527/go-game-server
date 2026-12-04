import type {
  HallBootConfig,
  HallBootRuntime,
  HallBootError,
} from "./boot-types";
import type { HallMatchPlayerRow, HallMatchTableRow } from "./store-types";
import http from "node:http";
import { initializeHotImportRuntime } from "../../shared/hotImport";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index";
import { createRpcWallet } from "../../game-server/src/wallet/rpcWallet";
import { attachGameProxy } from "./game-proxy";
import { isGameStaticHost, isHallApiPath, proxyToClientWeb } from "./static-proxy";
import { createMatchStore, createRoomStore } from "./store";

const REDIS_CHANNEL_MATCH = "match";

function loadConfig(): HallBootConfig {
  return loadServiceConfig("hall");
}

async function loadSnapshot(runtime: HallBootRuntime) {
  const matches = await runtime.rpc.lobby.listMatches();
  const rooms = await runtime.rpc.lobby.listRooms();
  let players: HallMatchPlayerRow[] = [];
  let tables: HallMatchTableRow[] = [];
  try {
    players = await runtime.rpc.lobby.listMatchPlayers();
  } catch (err) {
    runtime.log.error("load match players skipped", (err as HallBootError).message);
  }
  try {
    tables = await runtime.rpc.lobby.listMatchRooms();
  } catch (err) {
    runtime.log.error("load match rooms skipped", (err as HallBootError).message);
  }
  runtime.matchStore.replaceMatches(matches);
  runtime.matchStore.replacePlayers(players);
  runtime.matchStore.replaceTables(tables);
  runtime.roomStore.replace(rooms);
}

async function main() {
  initializeHotImportRuntime();
  const config = loadConfig();
  const log = console;
  const rpc = await initRpc(config, log);
  const matchStore = createMatchStore();
  const roomStore = createRoomStore();
  const runtime: HallBootRuntime = {
    config,
    log,
    matchStore,
    roomStore,
    rpc,
    wallet: createRpcWallet(rpc),
    store: rpc.lobby,
    bus: rpc.bus,
    gateway: rpc.gateway,
    env: env.isDev ? "dev" : "prod",
  };

  await loadSnapshot(runtime);
  rpc.bus.subscribe(REDIS_CHANNEL_MATCH, (message) => {
    matchStore.applyEnvelope(message);
  });

  // Initialize RPC and environment before loading the application.
  const { createApp } = await import("./create-app");
  const app = await createApp(runtime);
  const clientWeb = config.client_web || `127.0.0.1:${config.client_web_port || 4000}`;
  const server = http.createServer((req, res) => {
    if (env.isDev && isGameStaticHost(req.headers.host) && !isHallApiPath(req.url)) {
      proxyToClientWeb(req, res, clientWeb, log);
      return;
    }
    app(req, res);
  });
  if (env.isDev) {
    attachGameProxy(server, config.game_server || "127.0.0.1:11045", log);
  }

  const port = config.server_port || 11042;
  const host = config.server_ip || "0.0.0.0";
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  log.info(`[hall] listening http://${host}:${port} env=${runtime.env}`);
  if (env.isDev) {
    log.info(
      `[hall] open http://lobby.localhost:${port}/21/0?userId=10001&userToken=dev&openId=10001&v=2.0.1279`,
    );
  }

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
