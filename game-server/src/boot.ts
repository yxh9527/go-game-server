import type { GameBootRuntime, GameBootHandler, GameBootError } from "./types";
import type { RoomState } from "../../shared/types";
import { once } from "node:events";
import { createServiceLogger } from "../../shared/logger";
import http from "node:http";
import { initializeImportEx } from "../../shared/install-import-ex";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index";
import { createRegistry, findConfig } from "./registry";
import { createRpcWallet } from "./wallet/rpcWallet";
import { listenGameWebSockets } from "./websocket-server";
import { runResidentTick } from "../../shared/resident-tick";
import { createSessionRenewal } from "./core/session-renewal";
import { validateProductionFinance } from "../../shared/finance-policy";
import {
  acquireGameServerLease,
  gameServerSlot,
  logGameServerFault,
} from "../../shared/game-server-routing";
import type { ServiceLogSink } from "../../shared/logger";
import {
  createRobotPolicyStore,
  robotPolicyBusDeps,
  setRobotPolicyProvider,
} from "./core/robot/policy";
import {
  createTurntableFanBoDanAdapter,
  setFanBoDanAdapter,
} from "./core/control/electronic";

let logger: ServiceLogSink | undefined;
let hasGameListener = false;

function loadConfig() {
  return loadServiceConfig("game-server");
}

async function main() {
  initializeImportEx();
  const config = loadConfig();
  logger = createServiceLogger("game-server", config.game_server_instance_id);
  const { log, fatal, flush, close: closeLog } = logger;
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
          fatalFault(error, "game-server-lease-failed");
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
  const robotPolicy = createRobotPolicyStore(robotPolicyBusDeps(rpc.bus, log), {
    isDev: env.isDev,
  });
  runtime.robotPolicy = robotPolicy;
  setRobotPolicyProvider(() => robotPolicy.snapshot());
  setFanBoDanAdapter(createTurntableFanBoDanAdapter());
  await robotPolicy.start();
  const sessionRenewal = createSessionRenewal(runtime);
  runtime.sessionRenewal = sessionRenewal;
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
  function fatalFault(error: unknown, event: string) {
    // Closing listeners cannot cancel admitted game actions or in-flight wallet work.
    // Emit the room diagnostics synchronously and never yield back to that work.
    try {
      logGameServerFault({ ...runtime, log: { error: fatal } }, error, { event, fatal: true });
    } finally {
      process.exit(1);
    }
  }
  process.on("uncaughtException", (error) => fatalFault(error, "uncaughtException"));
  process.on("unhandledRejection", (error) => fatalFault(error, "unhandledRejection"));

  try {
    runtime.configs = await rpc.lobby.listRooms();
  } catch (err) {
    log.error("load room config failed", (err as GameBootError).message);
  }

  let handler: GameBootHandler;
  try {
    // 玩法在模块初始化时读取环境；先选好 RPC 环境，加载失败也必须走下面的租约释放。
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
  hasGameListener = true;

  const tickLoop = (runtime.residentTick ||= { task: null });
  const tickTimer = setInterval(() => {
    if (lease && !lease.isValid()) return;
    sockets.checkSeats?.(registry);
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
  const sessionRenewalTimer = setInterval(() => {
    if (lease && !lease.isValid()) return;
    void sessionRenewal.tick();
  }, 60_000);
  sessionRenewalTimer.unref();

  const port = config.server_port || 11041;
  server.listen(port, host);
  await once(server, "listening");
  if (lease) {
    await lease!.renew(metrics());
    runtime.gameServerDraining = lease!.draining;
  }
  log.info(
    `[game-server] listening http://${host}:${port} ws://${host}:${sockets.port} env=${runtime.env}`,
  );

  const shutdown = async () => {
    if (!handlerReady) return;
    handlerReady = false;
    clearInterval(tickTimer);
    clearInterval(sessionRenewalTimer);
    sockets.close();
    server.close();
    // Drain while we still own the lease, not after another process can acquire it.
    if (!lease || lease.isValid()) {
      await tickLoop.task;
      await handler.drainHistory?.();
    }
    if (lease?.isValid()) await flush();
    clearInterval(leaseTimer);
    if (lease) await lease.release().catch((error: unknown) => fatal(error));
    await closeRpc().catch(fail);
    if (!lease) await closeLog();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function fail(err: unknown) {
  // Config/import errors precede instance discovery but still belong in centralized logs.
  logger ??= createServiceLogger("game-server");
  try {
    if (hasGameListener) logger.fatal(err);
    else {
      logger.log.error(err);
      await logger.close();
    }
  } finally {
    process.exit(1);
  }
}

main().catch(fail);
