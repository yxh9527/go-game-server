import type {
  GameBootRuntime,
  GameHandlerExports,
  GameBootHandler,
  GameBootError,
} from "./boot-types.ts";
import type { RoomState } from "../../shared/types.ts";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index.ts";
import { watchHot } from "./hot.ts";
import { createRegistry, findConfig } from "./registry.ts";
import { createRpcWallet } from "./wallet/rpcWallet.ts";
import { MAX_FRAME_BYTES } from "./codec.ts";
import { runResidentTick } from "../../shared/resident-tick.ts";
import { validateProductionFinance } from "../../shared/finance-policy.ts";
import {
  acquireGameServerLease,
  gameServerSlot,
  logGameServerFault,
} from "../../shared/game-server-routing.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function loadConfig() {
  return loadServiceConfig("game-server");
}

async function main() {
  const config = loadConfig();
  const log = console;
  const rpc = await initRpc(config, log);
  let handlerReady = false;
  if (!env.isDev) validateProductionFinance(config);
  let lease: Awaited<ReturnType<typeof acquireGameServerLease>> | null = null,
    leaseTimer: ReturnType<typeof setInterval> | undefined;
  if ((config.game_servers?.length as number) > 1 || config.game_server_directory) {
    gameServerSlot(config);
    if (!env.isDev) {
      lease = await acquireGameServerLease(
        config,
        rpc.bus?.redis as import("../../shared/types.ts").RedisCommands,
      );
      let renewing = false;
      leaseTimer = setInterval(async () => {
        if (renewing) return;
        renewing = true;
        try {
          await lease!.renew(metrics());
          runtime.gameServerDraining = lease!.draining;
        } catch (error) {
          logGameServerFault(runtime, error, { event: "game-server-lease-failed", fatal: true });
          process.exit(1);
        } finally {
          renewing = false;
        }
      }, 8000);
      leaseTimer.unref();
    }
  }
  const registry = createRegistry();
  const runtime: GameBootRuntime = {
    config,
    log,
    registry,
    findConfig,
    configs: [],
    hotVersion: 0,
    rpc,
    wallet: createRpcWallet(rpc),
    store: rpc.lobby,
    bus: rpc.bus,
    gateway: rpc.gateway,
    env: env.isDev ? "dev" : "prod",
  };
  function metrics() {
    return {
      ready: handlerReady,
      tables: registry.tables.size,
      normalTables: [...registry.tables.values()].filter(
        (table: RoomState) => table.kind === "normal" && !table.mtt,
      ).length,
      hundredRooms: [...registry.tables.values()].filter(
        (table: RoomState) => table.kind === "hundred",
      ).length,
      matches: runtime.tournamentRooms?.matches?.size || 0,
      connections: registry.sessions.size,
      pid: process.pid,
      uptime: Math.floor(process.uptime()),
    };
  }
  process.on("uncaughtException", (error) => {
    logGameServerFault(runtime, error, { event: "uncaughtException", fatal: true });
    process.exit(1);
  });
  process.on("unhandledRejection", (error) => {
    logGameServerFault(runtime, error, { event: "unhandledRejection", fatal: true });
    process.exit(1);
  });

  try {
    runtime.configs = await rpc.lobby.listRooms();
  } catch (err) {
    log.error("load room config failed", (err as GameBootError).message);
  }

  let handler: GameBootHandler = {
    async onMessage(..._extra: unknown[]) {},
    tick() {},
  };

  async function apply(mod: GameHandlerExports, version: string, reason: string) {
    runtime.hotVersion = version;
    try {
      runtime.configs = await rpc.lobby.listRooms();
    } catch (err) {
      log.error("reload room config failed", (err as GameBootError).message);
    }
    handler = await mod.createHandler(runtime);
    handlerReady = true;
    runtime.getDevHoldemRecordDetail = handler.getDevHoldemRecordDetail;
    log.info(`[game-server] hot loaded v=${version} reason=${reason || "boot"}`);
  }

  const reload = watchHot({
    dir: here,
    extraDirs: [
      path.resolve(here, "../../shared"),
      ...(env.isDev
        ? [
            path.resolve(here, "../../cache/holdem"),
            path.resolve(here, "../../cache/zjh"),
            path.resolve(here, "../../cache/game-server"),
            path.resolve(here, "../../cache/rpc"),
          ]
        : []),
    ],
    entry: path.join(here, "create-handler.ts"),
    skip: (rel) =>
      rel.endsWith("boot.ts") ||
      rel.endsWith(".test.ts") ||
      rel.endsWith("hot.ts") ||
      rel.endsWith("registry.ts"),
    onReload: apply,
    log,
  });
  await reload("boot");

  const server = http.createServer((req, res) => {
    if (!handlerReady || (lease && !lease.isValid())) {
      res.statusCode = 503;
      res.end("game-server unavailable");
      return;
    }
    if (handler.handleLocalRequest?.(req, res)) return;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        code: 0,
        msg: "ok",
        data: {
          service: "game-server",
          env: runtime.env,
          hotVersion: runtime.hotVersion,
          tables: runtime.registry.tables.size,
          wallet: runtime.wallet.mode,
        },
      }),
    );
  });
  const wss = new WebSocketServer({ server, maxPayload: MAX_FRAME_BYTES });
  wss.on("connection", (ws) => {
    ws.on("error", (error) =>
      log.warn?.("[game-server] websocket error", (error as GameBootError).message),
    );
    ws.on("message", (data) => {
      if (!handlerReady || (lease && !lease.isValid())) {
        ws.close(1013, "game-server unavailable");
        return;
      }
      Promise.resolve(handler.onMessage(ws, data)).catch((error: unknown) => {
        const session = registry.session(ws),
          table =
            session && registry.getTable(session.roomId as number, session.agentId, session.gameId);
        logGameServerFault(runtime, error, { event: "game-message-failed", session, table });
      });
    });
    ws.on("close", () => {
      const session = registry.session(ws),
        table =
          session && registry.getTable(session.roomId as number, session.agentId, session.gameId);
      Promise.resolve(handler.onClose?.(ws)).catch((error: unknown) =>
        logGameServerFault(runtime, error, { event: "game-disconnect-failed", session, table }),
      );
    });
  });

  const tickLoop = (runtime.residentTick ||= { task: null });
  const tickTimer = setInterval(() => {
    if (!handlerReady || (lease && !lease.isValid())) return;
    void runResidentTick(
      tickLoop,
      () => handler.tick(),
      (error) =>
        logGameServerFault(runtime, error, {
          event: "game-tick-failed",
          table: (error as GameBootError).gameTable,
          fatal: !(error as GameBootError).gameTable,
        }),
    );
  }, 1000);

  const port = config.server_port || 11041;
  const host = config.server_ip || "0.0.0.0";
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  if (lease) {
    await lease!.renew(metrics());
    runtime.gameServerDraining = lease!.draining;
  }
  log.info(`[game-server] listening ws://${host}:${port} env=${runtime.env}`);

  const shutdown = async () => {
    clearInterval(leaseTimer);
    clearInterval(tickTimer);
    wss.close();
    server.close();
    if (lease) await lease.release().catch((error: unknown) => log.error(error));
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
