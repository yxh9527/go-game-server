import test from "node:test";
import assert from "node:assert/strict";
import { initializeHandlerRouting } from "../../shared/game-server-routing.ts";
import type { HandlerRoutingRuntime } from "../../shared/game-server-routing-types.ts";
import type { GameRuntime, GameServerNode } from "../../shared/types.ts";
import {
  createGameSessionStore,
  createInMemoryGameSessionBackend,
  upgradeGameSessionStore,
  GAME_SESSION_STORE_VERSION,
} from "../../shared/rpc/game-session-store.ts";
import type {
  SessionUpgradeRuntime,
  SessionUpgradeContext,
  LegacySessionCoordinator,
} from "../../shared/rpc/types/session-upgrade-types.ts";
import type { ControlSession, ControlSocket } from "../../game-server/src/session-control-types.ts";
import { adoptGameSessions } from "../../cache/game-server/session-coordination.ts";

const metaUrl = new URL("../../game-server/src/create-handler.ts", import.meta.url).href;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

test("routing initialization preserves the owner cache and topology fence while duplicate agent/game/mode rooms remain rejected", async () => {
  const pins = new Map<number, GameServerNode>(),
    runtime: HandlerRoutingRuntime = {
      config: {},
      hundredAgentOwners: pins,
      registry: { tables: new Map() },
    };
  const first = initializeHandlerRouting(runtime as unknown as GameRuntime),
    owner = await first.hundredOwner(7);
  assert.equal(await first.hundredOwner(7), owner);
  const second = initializeHandlerRouting(runtime as unknown as GameRuntime);
  assert.equal(runtime.hundredAgentOwners, pins);
  assert.equal(await second.hundredOwner(7), owner);
  const fresh = await second.hundredOwner(7, true);
  assert.notEqual(fresh, owner);
  assert.equal(pins.get(7), fresh);
  const pending = first.hundredOwner(7, true),
    replacement = new Map<number, GameServerNode>();
  runtime.hundredAgentOwners = replacement;
  const refreshed = await pending;
  assert.equal(replacement.get(7), refreshed);
  assert.equal(
    pins.get(7),
    fresh,
    "the old call reads the current owner field after awaiting discovery",
  );
  const tables = new Map([
    ["one", { kind: "hundred" as const, agentId: 7, roomType: 62, playMode: 0 }],
    ["other-agent", { kind: "hundred" as const, agentId: 8, roomType: 62, playMode: 1 }],
  ]);
  runtime.registry.tables = tables;
  initializeHandlerRouting(runtime as unknown as GameRuntime);
  tables.set("duplicate", { kind: "hundred", agentId: 7, roomType: 62, playMode: 1 });
  assert.throws(
    () => initializeHandlerRouting(runtime as unknown as GameRuntime),
    /同代理同百人玩法/,
  );
  tables.delete("duplicate");
  runtime.config = {
    game_server_instance_id: "one",
    game_servers: [
      { id: "one", slot: 0, address: "127.0.0.1:1000" },
      { id: "two", slot: 1, address: "127.0.0.1:1001" },
    ],
  };
  initializeHandlerRouting(runtime as unknown as GameRuntime);
  const signature = runtime.gameServerTopology,
    node = runtime.gameServerNode;
  runtime.config.game_servers![1].address = "127.0.0.1:1002";
  assert.throws(() => initializeHandlerRouting(runtime as unknown as GameRuntime), /Cannot change/);
  assert.equal(runtime.gameServerTopology, signature);
  assert.equal(runtime.gameServerNode, node);
  assert.equal(runtime.hundredAgentOwners, replacement);
  const verify = () => {
    // @ts-expect-error Owner records retain concrete node metadata.
    replacement.set(7, { id: "incomplete" });
    // @ts-expect-error The internal route identity is numeric.
    first.hundredOwner("7");
  };
  void verify;
});

test("a coordinator upgrade shares its original backend and publishes the new store only after old close completes", async (t) => {
  const backend = createInMemoryGameSessionBackend(),
    old = createGameSessionStore({ backend, instanceId: "upgrade-wait" }),
    gate = deferred(),
    entered = deferred();
  let closes = 0;
  const previous = {
    ...old,
    coordinationVersion: "legacy",
    async close() {
      closes++;
      entered.resolve();
      await gate.promise;
      await old.close();
    },
  };
  const runtime: SessionUpgradeRuntime = { env: "dev", bus: { gameSessions: previous } };
  const context: SessionUpgradeContext = {
    runtime: runtime as unknown as GameRuntime,
    metaUrl,
    v: "upgrade-before",
    rel: async () => {
      throw Error("memory-backed upgrade must not import development adoption");
    },
  };
  t.after(async () => {
    gate.resolve();
    await runtime.bus!.gameSessions?.close?.();
  });
  const pending = upgradeGameSessionStore(context);
  await entered.promise;
  assert.equal(runtime.bus!.gameSessions, previous);
  assert.equal(closes, 1);
  gate.resolve();
  await pending;
  const next = runtime.bus!.gameSessions!;
  assert.notEqual(next, previous);
  assert.equal(next.memoryBackend, backend);
  assert.equal(next.instanceId, "upgrade-wait");
  assert.equal(next.coordinationVersion, GAME_SESSION_STORE_VERSION);
  await upgradeGameSessionStore({ ...context, v: "upgrade-after" });
  assert.equal(runtime.bus!.gameSessions, next);
  assert.equal(closes, 1);
});

test("legacy development adoption preserves primary and auxiliary owners, original room identity and wallet data", async (t) => {
  const old = createGameSessionStore({
    backend: createInMemoryGameSessionBackend(),
    instanceId: "upgrade-private",
  });
  const primary: ControlSession & { wallet: number } = {
    userId: 9910042,
    agentId: 9917,
    roomId: 700000,
    roomType: 19,
    gameId: "holdem",
    inRoom: true,
    hasJoined: true,
    authenticated: true,
    loginRole: "primary",
    loginIdentity: "identity",
    loginId: "shared-login",
    socketId: "primary",
    wallet: 1000,
  };
  primary.loginAttempt = await old.beginAttempt(primary.userId);
  await old.claim(primary, { identity: "identity", attempt: primary.loginAttempt });
  await old.updateRoom(primary, { roomType: 19 });
  const secondary = { ...primary, loginRole: "hundred" as const, socketId: "secondary" };
  await old.claim(secondary, {
    identity: "identity",
    allowPair: true,
    attempt: primary.loginAttempt,
  });
  const sessions = new Map<ControlSocket, ControlSession>([
      [{ readyState: 1 }, primary],
      [{ readyState: 1 }, secondary],
    ]),
    registry = { sessions, getTable: () => ({ roomType: 19 }) };
  let closes = 0,
    imports = 0;
  const previous = {
    ...old,
    coordinationVersion: "private-legacy",
    memoryBackend: undefined,
    async close() {
      closes++;
      await old.close();
    },
  };
  const runtime = {
    env: "dev",
    bus: { gameSessions: previous as LegacySessionCoordinator },
    registry,
  };
  const context: SessionUpgradeContext = {
    runtime: runtime as unknown as GameRuntime,
    metaUrl,
    v: "private-adoption",
    rel: async <T>(meta, spec, version) => {
      imports++;
      assert.equal(meta, metaUrl);
      assert.equal(spec, "../../cache/game-server/session-coordination.ts");
      assert.equal(version, "private-adoption");
      return { adoptGameSessions } as T;
    },
  };
  t.after(async () => {
    const store = runtime.bus.gameSessions as ReturnType<typeof createGameSessionStore>;
    await store.release(primary);
    await store.close();
  });
  const login = primary.loginId;
  await upgradeGameSessionStore(context);
  const next = runtime.bus.gameSessions as ReturnType<typeof createGameSessionStore>;
  assert.equal(imports, 1);
  assert.equal(closes, 1);
  assert.equal(await next.verify(primary), true);
  assert.equal(await next.verify(secondary), true);
  assert.equal(primary.loginId, login);
  assert.equal(secondary.loginId, login);
  assert.equal(primary.wallet, 1000);
  assert.equal(secondary.wallet, 1000);
  assert.equal(primary.roomId, 700000);
  assert.equal(secondary.roomId, 700000);
  assert.equal(runtime.registry.sessions, sessions);
  assert.ok([...sessions.values()].includes(primary));
  assert.ok([...sessions.values()].includes(secondary));
});

test("failed adoption retains the original coordinator and production cannot fall back to a local store", async () => {
  const old = createGameSessionStore({
      backend: createInMemoryGameSessionBackend(),
      instanceId: "upgrade-rejected",
    }),
    failure = Error("adoption failed");
  let closes = 0,
    next: ReturnType<typeof createGameSessionStore> | undefined,
    production: ReturnType<typeof createGameSessionStore> | undefined;
  const previous = {
    ...old,
    coordinationVersion: "private-legacy",
    memoryBackend: undefined,
    async close() {
      closes++;
      await old.close();
    },
  };
  const runtime: SessionUpgradeRuntime = { env: "dev", bus: { gameSessions: previous } };
  const context: SessionUpgradeContext = {
    runtime: runtime as unknown as GameRuntime,
    metaUrl,
    v: "rejected",
    rel: async <T>() =>
      ({
        async adoptGameSessions(
          _runtime: GameRuntime,
          _previous: LegacySessionCoordinator,
          created: ReturnType<typeof createGameSessionStore>,
        ) {
          next = created;
          throw failure;
        },
      }) as T,
  };
  try {
    await assert.rejects(upgradeGameSessionStore(context), (error) => error === failure);
    assert.equal(runtime.bus!.gameSessions, previous);
    assert.equal(closes, 0);
    runtime.env = "prod";
    await upgradeGameSessionStore(context);
    production = runtime.bus!.gameSessions as ReturnType<typeof createGameSessionStore>;
    assert.notEqual(production, previous);
    assert.equal(closes, 1);
    await assert.rejects(production.beginAttempt(42), /Redis/);
  } finally {
    await old.close();
    await next?.close();
    await production?.close();
  }
});
