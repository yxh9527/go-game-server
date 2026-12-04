import type { GameBootRuntime, GameBootHandler, GameBootError } from "./boot-types";
import type { RoomState } from "../../shared/types";
import http from "node:http";
import { initializeImportEx } from "../../shared/install-import-ex";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index";
import { createRegistry, findConfig } from "./registry";
import { createRpcWallet } from "./wallet/rpcWallet";
import { listenGameWebSockets } from "./websocket-server";
import { runResidentTick } from "../../shared/resident-tick";
import { validateProductionFinance } from "../../shared/finance-policy";
import {
  acquireGameServerLease,
  gameServerSlot,
  logGameServerFault,
} from "../../shared/game-server-routing";

function loadConfig() {
  return loadServiceConfig("game-server");
}

async function main() {
  initializeImportEx();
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
        rpc.bus?.redis as import("../../shared/types").RedisCommands,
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

  let handler: GameBootHandler;
  try {
    const { createHandler } = await import("./create-handler");
    handler = await createHandler(runtime);
  } catch (error) {
    // PM2 can retry before the lease expires, even when startup never listened.
    clearInterval(leaseTimer);
    if (lease) await lease.release().catch((failure: unknown) => log.error(failure));
    await closeRpc().catch((failure: unknown) => log.error(failure));
    throw error;
  }
  runtime.getDevHoldemRecordDetail = handler.getDevHoldemRecordDetail;
  handlerReady = true;

  const server = http.createServer((req, res) => {
    if (lease && !lease.isValid()) {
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
          tables: runtime.registry.tables.size,
          wallet: runtime.wallet.mode,
        },
      }),
    );
  });
  const host = config.server_ip || "0.0.0.0";
  const wsPort = config.game_ws_port ?? 11045;
  const sockets = listenGameWebSockets(host, wsPort, {
    async onMessage(ws, data) {
      if (lease && !lease.isValid()) {
        ws.close?.(1013, "game-server unavailable");
        return;
      }
      try {
        await handler.onMessage(ws, data);
      } catch (error) {
        const session = registry.session(ws),
          table =
            session && registry.getTable(session.roomId as number, session.agentId, session.gameId);
        logGameServerFault(runtime, error, { event: "game-message-failed", session, table });
      }
    },
    async onClose(ws) {
      const session = registry.session(ws),
        table =
          session && registry.getTable(session.roomId as number, session.agentId, session.gameId);
      try {
        await handler.onClose?.(ws);
      } catch (error) {
        logGameServerFault(runtime, error, { event: "game-disconnect-failed", session, table });
      }
    },
  });

  const tickLoop = (runtime.residentTick ||= { task: null });
  const tickTimer = setInterval(() => {
    if (lease && !lease.isValid()) return;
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
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  if (lease) {
    await lease!.renew(metrics());
    runtime.gameServerDraining = lease!.draining;
  }
  log.info(
    `[game-server] listening http://${host}:${port} ws://${host}:${sockets.port} env=${runtime.env}`,
  );

  const shutdown = async () => {
    clearInterval(leaseTimer);
    clearInterval(tickTimer);
    sockets.close();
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
