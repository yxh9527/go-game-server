import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import type { TestContext } from "node:test";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "acorn";
import vm from "node:vm";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { createRegistry, findConfig } from "../../game-server/src/registry";
import { MAX_FRAME_BYTES } from "../../game-server/src/codec";
import { runResidentTick } from "../../shared/resident-tick";
import { initializeImportEx } from "../../shared/install-import-ex";
import { productionFinanceConfig, validateProductionFinance } from "../../shared/finance-policy";
import { listenGameWebSockets } from "../../game-server/src/websocket-server";
import type {
  GameBootRuntime,
  GameBootHandler,
  GameHandlerExports,
} from "../../game-server/src/types";
import type { FaultOptions } from "../../shared/types";
import type { acquireGameServerLease } from "../../shared/game-server-routing";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
interface Timer {
  work: () => unknown;
  delay: number;
  unref(): void;
}
async function boot(
  t: TestContext,
  {
    failInitial = false,
    handlerFailure = undefined as Error | undefined,
    configFailure = undefined as Error | undefined,
    readyRenewFailure = undefined as Error | undefined,
    releaseFailure = undefined as Error | undefined,
    drain = Promise.resolve(),
    handler = { onMessage() {}, tick() {} } as GameBootHandler,
  } = {},
) {
  let runtime!: GameBootRuntime,
    server!: http.Server,
    wsPort = 0,
    closeWebSockets: (() => void) | undefined,
    valid = true,
    renewFailure: unknown = readyRenewFailure,
    logCloses = 0,
    closed = 0,
    released = 0,
    loads = 0;
  const timers = new Set<Timer>(),
    signals = new Map<string, (...args: unknown[]) => unknown>(),
    logs: unknown[][] = [],
    fatalLogs: unknown[][] = [],
    exits: number[] = [],
    faults: { error: unknown; options: FaultOptions }[] = [],
    faultWaiters: (() => void)[] = [],
    renewals: unknown[] = [];
  const lease: Awaited<ReturnType<typeof acquireGameServerLease>> = {
    isValid: () => valid,
    draining: false,
    async renew(metrics) {
      renewals.push(metrics);
      if (renewFailure) throw renewFailure;
    },
    async release() {
      released++;
      if (releaseFailure) throw releaseFailure;
      return true;
    },
  };
  const rpc = {
    lobby: {
      async listRooms() {
        loads++;
        if (failInitial && loads === 1) throw Error("initial source unavailable");
        return [{ game_room_config_id: 70, room_type: 19 }];
      },
    },
    common: {},
    gateway: {},
    bus: {
      redis: {},
      async getCache() {
        return null;
      },
      subscribe() {},
    },
  };
  const robotPolicy = {
    async start() {},
    snapshot() {
      return { mode: "off" };
    },
    robotsEnabled() {
      return false;
    },
    hundredBotsEnabled() {
      return false;
    },
    maxHumansPerTable() {
      return Number.POSITIVE_INFINITY;
    },
    allowsHumanSeat() {
      return true;
    },
  };
  const importedHandler: GameHandlerExports = {
    async createHandler(raw) {
      runtime = raw as GameBootRuntime;
      if (handlerFailure) throw handlerFailure;
      return handler;
    },
  };
  let source = stripTypeScriptTypes(
    fs.readFileSync(new URL("../../game-server/src/boot.ts", import.meta.url), "utf8"),
    { mode: "strip" },
  );
  const ast = parse(source, { sourceType: "module", ecmaVersion: "latest" });
  for (const node of [...ast.body].reverse())
    if (node.type === "ImportDeclaration" || node === ast.body.at(-1))
      source = source.slice(0, node.start) + source.slice(node.end);
  source = source.replace('import("./create-handler")', "Promise.resolve(importedHandler)");
  const listenWebSockets: typeof listenGameWebSockets = (host, _port, handlers) => {
    const listener = listenGameWebSockets(host, 0, handlers);
    wsPort = listener.port;
    closeWebSockets = () => {
      closeWebSockets = undefined;
      listener.close();
    };
    return { port: wsPort, close: closeWebSockets };
  };
  const context = vm.createContext({
    importedHandler,
    listenGameWebSockets: listenWebSockets,
    createRegistry,
    findConfig,
    runResidentTick,
    createSessionRenewal: () => ({ tick: async () => {} }),
    createRobotPolicyStore: () => robotPolicy,
    robotPolicyBusDeps: () => ({}),
    setRobotPolicyProvider() {},
    createTurntableFanBoDanAdapter: () => ({ id: "test-fan-bo-dan" }),
    setFanBoDanAdapter() {},
    validateProductionFinance,
    gameServerSlot: () => ({ id: "test-node" }),
    acquireGameServerLease: async () => lease,
    once,
    initializeImportEx,
    createServiceLogger: () => ({
      log: {
        info: (...values: unknown[]) => logs.push(values),
        warn: (...values: unknown[]) => logs.push(values),
        error: (...values: unknown[]) => logs.push(values),
      },
      fatal: (...values: unknown[]) => fatalLogs.push(values),
      flush: () => drain,
      close: () => {
        logCloses++;
        return drain;
      },
    }),
    env: { isDev: false },
    loadServiceConfig: () => {
      if (configFailure) throw configFailure;
      return {
        server_ip: "127.0.0.1",
        server_port: 11041,
        game_server_instance_id: "test-node",
        game_server_directory: true,
        finance: productionFinanceConfig(),
      };
    },
    initRpc: async () => rpc,
    closeRpc: async () => {
      closed++;
    },
    createRpcWallet: () => ({ mode: "online" }),
    http: {
      createServer(work: http.RequestListener) {
        server = http.createServer(work);
        const listen = server.listen;
        server.listen = function (_port: number, _host: string, done: () => void) {
          return listen.call(server, 0, "127.0.0.1", done);
        } as typeof server.listen;
        return server;
      },
    },
    setInterval(work: () => unknown, delay: number) {
      const timer: Timer = { work, delay, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearInterval(timer: Timer) {
      timers.delete(timer);
    },
    logGameServerFault(_runtime: unknown, error: unknown, options: FaultOptions) {
      faults.push({ error, options });
      faultWaiters.shift()?.();
    },
    process: {
      pid: 1234,
      uptime: () => 12,
      on: (name: string, work: (...args: unknown[]) => unknown) => signals.set(name, work),
      exit: (code: number) => exits.push(code),
    },
  });
  vm.runInContext(source, context);
  const main = vm.runInContext("main", context) as () => Promise<void>;
  if (handlerFailure || configFailure || readyRenewFailure) {
    const fail = vm.runInContext("fail", context) as (error: unknown) => Promise<void>;
    await main().catch(fail);
  } else {
    await main();
  }
  const sockets: WebSocket[] = [];
  t.after(
    () =>
      new Promise<void>((resolve) => {
        for (const ws of sockets) ws.terminate();
        closeWebSockets?.();
        for (const timer of [...timers]) timers.delete(timer);
        if (!server) return resolve();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = "http://127.0.0.1:" + (server?.address() as AddressInfo | null)?.port;
  const wsOrigin = "ws://127.0.0.1:" + wsPort;
  return {
    runtime,
    server,
    origin,
    timers,
    signals,
    logs,
    fatalLogs,
    get logCloses() {
      return logCloses;
    },
    exits,
    faults,
    renewals,
    get closed() {
      return closed;
    },
    get released() {
      return released;
    },
    get loads() {
      return loads;
    },
    nextFault() {
      return new Promise<void>((resolve) => faultWaiters.push(resolve));
    },
    invalidate() {
      valid = false;
    },
    failRenewal(error: unknown) {
      renewFailure = error;
    },
    timer(delay: number) {
      const timer = [...timers].find((timer) => timer.delay === delay);
      assert.ok(timer);
      return timer;
    },
    async connect() {
      const ws = new WebSocket(wsOrigin);
      sockets.push(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      return ws;
    },
  };
}

test("configuration errors drain before exit, but failed ready registration cannot leave a live game process waiting for logs", async (t) => {
  const configError = Error("invalid config snapshot");
  const startup = await boot(t, { configFailure: configError });
  assert.deepEqual(startup.logs, [[configError]]);
  assert.equal(startup.logCloses, 1);
  assert.deepEqual(startup.exits, [1]);

  const ownershipError = Error("ready registration lost ownership");
  const live = await boot(t, { readyRenewFailure: ownershipError });
  assert.ok(live.server.listening); // The stubbed exit intercepts termination after binding.
  assert.deepEqual(live.fatalLogs, [[ownershipError]]);
  assert.equal(live.logCloses, 0);
  assert.deepEqual(live.exits, [1]);
});

test("graceful shutdown waits for confirmed history before closing RPC or releasing the lease", async (t) => {
  const done = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const f = await boot(t, { handler: {
    onMessage() {}, tick() {},
    drainHistory() { started.resolve(); return done.promise; },
  } });
  const stopping = f.signals.get("SIGTERM")!();
  await started.promise;
  assert.equal(f.closed, 0);
  assert.equal(f.released, 0);
  done.resolve();
  await stopping;
  assert.equal(f.closed, 1);
  assert.equal(f.released, 1);
});

test("graceful log draining holds the game lease until the listener has stopped", async (t) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const error = Error("lease release failed");
  const f = await boot(t, { drain: promise, releaseFailure: error });
  const shutdown = f.signals.get("SIGTERM")!();
  try {
    assert.equal(f.server.listening, false);
    assert.equal(f.logCloses, 0);
    assert.equal(f.released, 0);
    assert.deepEqual(f.exits, []);
  } finally {
    resolve();
    await shutdown;
  }
  assert.equal(f.released, 1);
  assert.deepEqual(f.fatalLogs, [[error]]);
  assert.deepEqual(f.exits, [0]);
});

test("game boot releases its Redis lease immediately when handler startup fails", async (t) => {
  const error = Error("storage unavailable");
  const f = await boot(t, { handlerFailure: error });
  assert.deepEqual(f.logs, [[error]]);
  assert.equal(f.logCloses, 1);
  assert.deepEqual(f.exits, [1]);
  assert.equal(f.released, 1);
  assert.equal(f.closed, 1);
  assert.equal(f.timers.size, 0);
  assert.equal(f.server, undefined);
});

test("game boot logs an unavailable initial config source and serves health once its handler is ready", async (t) => {
  const f = await boot(t, { failInitial: true });
  assert.ok(
    f.logs.some(
      (values) =>
        values[0] === "load room config failed" && values[1] === "initial source unavailable",
    ),
  );
  assert.equal(f.loads, 1);
  assert.deepEqual(Array.from(f.runtime.configs), []);
  const health = await (await fetch(f.origin)).json();
  assert.equal(health.data.service, "game-server");
  assert.equal(health.data.wallet, "online");
  assert.equal(f.renewals.length, 1);
  const verify = (
    actual: typeof import("../../game-server/src/create-handler"),
  ): GameHandlerExports => actual;
  void verify;
  const invalid = () => {
    // @ts-expect-error Startup handlers need the original dispatcher capabilities.
    const handler: GameBootHandler = { tick: 42 };
    // @ts-expect-error Resident tick work must remain a Promise.
    f.runtime.residentTick!.task = "busy";
    void handler;
  };
  void invalid;
});

test("game boot does not overlap ticks while a WebSocket request arrives", async (t) => {
  const tickGate = deferred(),
    tickStarted = deferred();
  let ticks = 0;
  const f = await boot(t, {
    handler: {
      async tick() {
        ticks++;
        tickStarted.resolve();
        await tickGate.promise;
      },
      onMessage(ws, data) {
        ws.send(String(data.length));
      },
    },
  });
  const timer = f.timer(1000);
  timer.work();
  await tickStarted.promise;
  const pending = f.runtime.residentTick!.task;
  try {
    for (let count = 0; count < 10; count++) timer.work();
    assert.equal(ticks, 1);
    const ws = await f.connect();
    const reply = once(ws, "message");
    ws.send("request");
    assert.equal((await reply)[0].toString(), "7");
  } finally {
    tickGate.resolve();
    await pending;
  }
  timer.work();
  await f.runtime.residentTick!.task;
  assert.equal(ticks, 2);
});

test(
  "native game sockets reject messages above the frame limit before dispatch",
  { timeout: 5000 },
  async (t) => {
    let messages = 0;
    const f = await boot(t, {
      handler: {
        onMessage(peer, data) {
          messages++;
          peer.send(String(data.length));
        },
        tick() {},
      },
    });
    const ws = await f.connect();
    const reply = once(ws, "message");
    ws.send(Buffer.alloc(MAX_FRAME_BYTES));
    const [raw] = await reply;
    assert.equal(raw.toString(), String(MAX_FRAME_BYTES));

    const closed = once(ws, "close");
    ws.send(Buffer.alloc(MAX_FRAME_BYTES + 1));
    await closed;
    assert.equal(messages, 1);
  },
);

test("expired game lease blocks HTTP and socket actions and renewal failures keep the original fatal fault", async (t) => {
  const f = await boot(t),
    ws = await f.connect();
  f.invalidate();
  const response = await fetch(f.origin);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "game-server unavailable");
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  ws.send("blocked");
  assert.deepEqual(await closed, { code: 1013, reason: "game-server unavailable" });
  const error = Error("original lease failure");
  f.failRenewal(error);
  await f.timer(8000).work();
  assert.equal(f.faults[0].error, error);
  assert.equal(f.faults[0].options.event, "game-server-lease-failed");
  assert.equal(f.faults[0].options.fatal, true);
  assert.deepEqual(f.exits, [1]);
});

test("game tick faults preserve scoped table diagnostics and shutdown clears the original timers and RPC", async (t) => {
  const table = { roomId: 700000 },
    error = Object.assign(Error("table failure"), { gameTable: table });
  let tickError: Error = error;
  const f = await boot(t, {
    handler: {
      onMessage() {},
      tick() {
        throw tickError;
      },
    },
  });
  f.timer(1000).work();
  await f.runtime.residentTick!.task;
  assert.equal(f.faults[0].error, error);
  assert.equal(f.faults[0].options.table, table);
  assert.equal(f.faults[0].options.fatal, false);
  const global = Error("global tick failure");
  tickError = global;
  f.timer(1000).work();
  await f.runtime.residentTick!.task;
  assert.equal(f.faults[1].error, global);
  assert.equal(f.faults[1].options.fatal, true);
  await f.signals.get("SIGTERM")!();
  assert.equal(f.timers.size, 0);
  assert.equal(f.closed, 1);
  assert.deepEqual(f.exits, [0]);
});
