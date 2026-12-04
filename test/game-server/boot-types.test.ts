import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import type { TestContext } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "acorn";
import vm from "node:vm";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { createRegistry, findConfig } from "../../game-server/src/registry.ts";
import { encodeFrame, MAX_FRAME_BYTES } from "../../game-server/src/codec.ts";
import { runResidentTick } from "../../shared/resident-tick.ts";
import { productionFinanceConfig, validateProductionFinance } from "../../shared/finance-policy.ts";
import { listenGameWebSockets } from "../../game-server/src/websocket-server.ts";
import type {
  GameBootRuntime,
  GameBootHandler,
  GameHandlerExports,
} from "../../game-server/src/boot-types.ts";
import type { HotWatchOptions } from "../../shared/hot-watch-types.ts";
import type { FaultOptions } from "../../shared/game-server-routing-types.ts";
import type { acquireGameServerLease } from "../../shared/game-server-routing.ts";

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
async function boot(t: TestContext, { failInitial = false } = {}) {
  let runtime!: GameBootRuntime,
    watch!: HotWatchOptions<GameHandlerExports>,
    server!: http.Server,
    wsPort = 0,
    closeWebSockets: (() => void) | undefined,
    valid = true,
    renewFailure: unknown,
    closed = 0,
    loads = 0;
  const timers = new Set<Timer>(),
    signals = new Map<string, (...args: unknown[]) => unknown>(),
    logs: unknown[][] = [],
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
    bus: { redis: {} },
  };
  const make = (handler: GameBootHandler): GameHandlerExports => ({
    async createHandler(raw) {
      runtime = raw as GameBootRuntime;
      return handler;
    },
  });
  const original: GameBootHandler = { onMessage: (ws) => ws.send("original"), tick() {} };
  let module = make(original);
  let source = stripTypeScriptTypes(
    fs.readFileSync(new URL("../../game-server/src/boot.ts", import.meta.url), "utf8"),
    { mode: "strip" },
  );
  const ast = parse(source, { sourceType: "module", ecmaVersion: "latest" });
  for (const node of [...ast.body].reverse())
    if (node.type === "ImportDeclaration" || node === ast.body.at(-1))
      source = source.slice(0, node.start) + source.slice(node.end);
  source = source.replaceAll(
    "import.meta.url",
    JSON.stringify(new URL("../../game-server/src/boot.ts", import.meta.url).href),
  );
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
    path,
    fileURLToPath,
    listenGameWebSockets: listenWebSockets,
    createRegistry,
    findConfig,
    runResidentTick,
    validateProductionFinance,
    gameServerSlot: () => ({ id: "test-node" }),
    acquireGameServerLease: async () => lease,
    console: {
      info: (...values: unknown[]) => logs.push(values),
      warn: (...values: unknown[]) => logs.push(values),
      error: (...values: unknown[]) => logs.push(values),
    },
    env: { isDev: false },
    loadServiceConfig: () => ({
      server_ip: "127.0.0.1",
      server_port: 11041,
      game_server_directory: true,
      finance: productionFinanceConfig(),
    }),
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
    watchHot(options: HotWatchOptions<GameHandlerExports>) {
      watch = options;
      return (reason: string) => options.onReload(module, "boot-version", reason);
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
  await main();
  const sockets: WebSocket[] = [];
  t.after(
    () =>
      new Promise<void>((resolve) => {
        for (const ws of sockets) ws.terminate();
        closeWebSockets?.();
        for (const timer of [...timers]) timers.delete(timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const wsOrigin = "ws://127.0.0.1:" + wsPort;
  return {
    runtime,
    watch,
    server,
    origin,
    timers,
    signals,
    logs,
    exits,
    faults,
    renewals,
    make,
    get closed() {
      return closed;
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
    async reload(next: GameHandlerExports) {
      module = next;
      await watch.onReload(next, "replacement-version", "test");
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

test("typed game boot retains its initial failure log, same registry and config reload while checking actual handler exports", async (t) => {
  const f = await boot(t, { failInitial: true });
  assert.ok(
    f.logs.some(
      (values) =>
        values[0] === "load room config failed" && values[1] === "initial source unavailable",
    ),
  );
  assert.equal(f.loads, 2);
  assert.equal(f.runtime.configs[0].game_room_config_id, 70);
  const registry = f.runtime.registry,
    health = await (await fetch(f.origin)).json();
  assert.equal(health.data.service, "game-server");
  assert.equal(health.data.wallet, "online");
  assert.equal(f.renewals.length, 1);
  await f.reload(f.make({ onMessage() {}, tick() {} }));
  assert.equal(f.runtime.registry, registry);
  assert.equal(f.loads, 3);
  const verify = (
    actual: typeof import("../../game-server/src/create-handler.ts"),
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

test("resident game boot preserves a pending tick and old socket request while a replacement updates the same listener", async (t) => {
  const f = await boot(t),
    tickGate = deferred(),
    tickStarted = deferred(),
    messageGate = deferred(),
    messageStarted = deferred();
  let oldTicks = 0,
    newTicks = 0;
  let retainedMessage: Buffer | undefined;
  await f.reload(
    f.make({
      async tick() {
        oldTicks++;
        tickStarted.resolve();
        await tickGate.promise;
      },
      async onMessage(ws, data) {
        messageStarted.resolve();
        await messageGate.promise;
        retainedMessage = data;
        ws.send("old request");
      },
    }),
  );
  const timer = f.timer(1000);
  timer.work();
  await tickStarted.promise;
  const pending = f.runtime.residentTick!.task,
    ws = await f.connect(),
    reply = new Promise<string>((resolve) => ws.once("message", (raw) => resolve(raw.toString())));
  const request = encodeFrame(1105, { userId: 42 });
  ws.send(request);
  await messageStarted.promise;
  try {
    await assert.rejects(
      f.reload({
        createHandler: async () => {
          throw Error("broken handler");
        },
      }),
      /broken handler/,
    );
    assert.equal((await (await fetch(f.origin)).json()).data.service, "game-server");
    await f.reload(
      f.make({
        onMessage: (peer) => peer.send("new handler"),
        tick() {
          newTicks++;
        },
      }),
    );
    for (let count = 0; count < 10; count++) timer.work();
    assert.equal(f.runtime.residentTick!.task, pending);
    assert.equal(oldTicks, 1);
    assert.equal(newTicks, 0);
    tickGate.resolve();
    await pending;
    timer.work();
    await f.runtime.residentTick!.task;
    assert.equal(newTicks, 1);
    messageGate.resolve();
    assert.equal(await reply, "old request");
    assert.deepEqual(retainedMessage, request);
    const current = new Promise<string>((resolve) =>
      ws.once("message", (raw) => resolve(raw.toString())),
    );
    ws.send("next");
    assert.equal(await current, "new handler");
    assert.equal(f.server.listening, true);
    assert.equal(f.timer(1000), timer);
  } finally {
    tickGate.resolve();
    messageGate.resolve();
    ws.close();
  }
});

test(
  "native game sockets reject messages above the frame limit before dispatch",
  { timeout: 5000 },
  async (t) => {
    const f = await boot(t);
    let messages = 0;
    await f.reload(
      f.make({
        onMessage(peer, data) {
          messages++;
          peer.send(String(data.length));
        },
        tick() {},
      }),
    );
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
  const f = await boot(t),
    table = { roomId: 700000 },
    error = Object.assign(Error("table failure"), { gameTable: table });
  await f.reload(
    f.make({
      onMessage() {},
      tick() {
        throw error;
      },
    }),
  );
  f.timer(1000).work();
  await f.runtime.residentTick!.task;
  assert.equal(f.faults[0].error, error);
  assert.equal(f.faults[0].options.table, table);
  assert.equal(f.faults[0].options.fatal, false);
  const global = Error("global tick failure");
  await f.reload(
    f.make({
      onMessage() {},
      tick() {
        throw global;
      },
    }),
  );
  f.timer(1000).work();
  await f.runtime.residentTick!.task;
  assert.equal(f.faults[1].error, global);
  assert.equal(f.faults[1].options.fatal, true);
  for (const file of ["boot.ts", "registry.ts", "hot.ts", "websocket-server.ts"])
    assert.equal(f.watch.skip!(file), true);
  await f.signals.get("SIGTERM")!();
  assert.equal(f.timers.size, 0);
  assert.equal(f.closed, 1);
  assert.deepEqual(f.exits, [0]);
});
