import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRoomAccess, createRoomPool } from "../../../game-server/src/core/room-pool.ts";
import { createRegistry, findConfig } from "../../../game-server/src/registry.ts";
import * as routing from "../../../shared/game-server-routing.ts";
import { resolveRoomGameRoute, createGameRouteIndex } from "../../../shared/rpc/game-routes.ts";
import type { GameRuntime, RoomConfig } from "../../../shared/types.ts";
import type { PoolGame, PoolTable } from "../../../game-server/src/core/room-pool-types.ts";
import type { RoomAccessContext } from "../../../game-server/src/core/room-access-types.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

function fixture(
  configs: RoomConfig[] = [
    { game_room_config_id: 70, room_type: 19, state: 1, play_mode: 0, room_index: 0 },
  ],
) {
  const registry = createRegistry(),
    made: PoolTable[] = [];
  const games = new Map<number, PoolGame>();
  for (const [roomType, id, kind] of [
    [19, "holdem", "normal"],
    [101, "holdem", "normal"],
    [50, "baccarat", "hundred"],
    [53, "hundred-niuniu", "hundred"],
    [62, "turntable", "hundred"],
  ] as const) {
    games.set(roomType, {
      id,
      kind,
      maxPeople: () => 7,
      createTable(roomId, type, cfg) {
        const table: PoolTable = {
          roomId,
          roomType: type,
          gameId: id,
          kind,
          cfg,
          playMode: cfg?.play_mode,
          members: [],
          observers: [],
        };
        made.push(table);
        return table;
      },
    });
  }
  const gameOf = (type: number | undefined) => games.get(type!);
  const runtime: GameRuntime = {
    env: "dev",
    registry,
    configs,
    config: {},
    findConfig,
    log: { error() {} },
  };
  const pool = createRoomPool(runtime, gameOf);
  const context: RoomAccessContext = {
    runtime,
    gameOf,
    pool,
    financeRoutes: null,
    ...routing,
    resolveRoomGameRoute,
  };
  return { runtime, registry, configs, pool, context, made, access: createRoomAccess(context) };
}

test("room access contracts preserve registered owner objects and reject invalid identities, other owners and unavailable finance routes", () => {
  const f = fixture(),
    table = f.access.ensureTable(700000, 19, 7)!;
  assert.equal(f.registry.getTable(700000, 7, "holdem"), table);
  assert.equal(f.access.ensureTable(700000, 19, 7), table);
  assert.equal(f.made.length, 1);
  for (const id of [0, -1, 1.5, NaN, Infinity]) assert.equal(f.access.ensureTable(id, 19, 7), null);
  assert.equal(f.access.ensureTable(700000, 50, 7), null);
  assert.equal(f.made.length, 1);
  delete table.agentId;
  assert.equal(f.access.ensureTable(700000, 19, 7), table);
  assert.equal(table.agentId, 7);
  const state = f.registry.roomPoolState,
    created = f.made.length;
  f.context.gameServerForRoom = () => ({ ...routing.gameServerSlot({}), id: "different-owner" });
  assert.equal(createRoomAccess(f.context).ensureTable(700000, 19, 7), null);
  assert.equal(f.registry.roomPoolState, state);
  assert.equal(f.made.length, created);
  f.context.gameServerForRoom = routing.gameServerForRoom;
  f.context.financeRoutes = createGameRouteIndex([
    { gameType: 19, roomType: 19, number: 1, symbol: "holdem", state: 1, isFrozen: 1 },
  ]);
  table.cfg.game_type = 19;
  assert.throws(() => createRoomAccess(f.context).ensureTable(700000, 19, 7), /maintenance/);
  assert.equal(f.registry.getTable(700000, 7, "holdem"), table);
  const verify = () => {
    // @ts-expect-error Room identities reaching this internal helper are numeric.
    f.access.ensureTable("700000", 19, 7);
    // @ts-expect-error A selected room cannot be treated as a string.
    const selected: string = f.access.hundredTable({ agentId: 7 }, { roomType: 50 });
    void selected;
    // @ts-expect-error Existing pool capabilities are required, rather than an untyped placeholder.
    createRoomAccess({ ...f.context, pool: { track: 42 } });
  };
  void verify;
});

test("ordinary room admission preserves configuration and stale identity guards without creating tournament or distributed rooms", () => {
  const f = fixture();
  for (const id of [700001, 710000]) assert.equal(f.access.ensureTable(id, 19, 7), null);
  f.configs[0].state = 0;
  assert.equal(f.access.ensureTable(700000, 19, 7), null);
  f.configs[0].state = 1;
  assert.equal(f.access.ensureTable(1010000, 101, 7), null);
  assert.equal(f.made.length, 0);
  f.runtime.config = { game_server_directory: true };
  assert.equal(f.access.ensureTable(700000, 19, 7), null);
  f.runtime.config = {};
  const table = f.access.ensureTable(700000, 19, 7)!;
  const state = f.registry.roomPoolState;
  f.registry.removeTable(700000, 7, "holdem");
  assert.equal(f.access.ensureTable(700000, 19, 7), null);
  assert.equal(f.registry.roomPoolState, state);
  assert.equal(f.made.length, 1);
  assert.equal(table.roomId, 700000);
  const prod = fixture([]);
  prod.runtime.env = "prod";
  assert.equal(prod.access.ensureTable(700000, 19, 7), null);
  assert.equal(prod.made.length, 0);
  // Original development fallback passes the original missing config to the game's defaults.
  const dev = fixture([]),
    fallback = dev.access.ensureTable(700000, 19, 7)!;
  assert.equal(fallback.cfg, null);
  assert.equal(dev.made.length, 1);
});

test("hundred room selection retains default modes, canonical live room preference, agent scope and fixed owner rejection", () => {
  const configs: RoomConfig[] = [
    { game_room_config_id: 50, room_type: 50, play_mode: 1, state: 1 },
    { game_room_config_id: 51, room_type: 50, play_mode: 1, state: 1 },
    { game_room_config_id: 53, room_type: 53, play_mode: 0, state: 1 },
    { game_room_config_id: 62, room_type: 62, play_mode: 0, state: 1 },
  ];
  const f = fixture(configs),
    session = { agentId: 7 };
  const first = f.access.hundredTable(session)!;
  assert.equal(first.roomId, 500000);
  assert.equal(f.access.hundredTable(session, { roomType: "50", roomId: "500000" }), first);
  assert.equal(f.access.ensureTable(510000, 50, 7), null);
  assert.equal(f.access.hundredTable(session, { roomType: 50, roomId: 510000 }), null);
  assert.equal(f.access.hundredTable(session, { roomType: 53 })!.roomId, 530000);
  const turntable = f.access.hundredTable(session, { roomType: 62, playMode: 1 })!;
  assert.equal(turntable.roomId, 620000);
  assert.equal(f.access.hundredTable(session, { roomType: 62, playMode: 0 }), turntable);
  const other = f.access.hundredTable({ agentId: 8 });
  assert.notEqual(other, first);
  assert.equal(other!.agentId, 8);
  assert.equal(
    f.access.registeredHundredGame({
      agentId: 7,
      hundredRoomId: first.roomId,
      hundredGameId: first.gameId,
    }),
    true,
  );
  assert.equal(
    f.access.registeredHundredGame({
      agentId: 9,
      hundredRoomId: first.roomId,
      hundredGameId: first.gameId,
    }),
    false,
  );
  const adopted = fixture(configs),
    legacy = adopted.context.gameOf(50)!.createTable(510000, 50, configs[1]);
  legacy.agentId = 7;
  adopted.registry.setTable(
    510000,
    legacy as unknown as import("../../../shared/types.ts").RoomState,
    7,
    "baccarat",
  );
  assert.equal(adopted.access.hundredTable(session), legacy);
  assert.equal(adopted.access.ensureTable(500000, 50, 7), null);
  f.runtime.config = { game_server_directory: true };
  f.runtime.hundredAgentOwners = new Map([
    [9, { ...routing.gameServerSlot({}), id: "different-owner" }],
  ]);
  assert.throws(() => f.access.hundredTable({ agentId: 9 }), /不属于当前实例/);
  assert.equal(f.made.filter((table) => table.agentId === 9).length, 0);
});

test("real access factory replacement shares the resident registry and original pool progress without reviving removed room identities", async () => {
  const f = fixture(),
    hot = historyFixture([
      fileURLToPath(new URL("../../../game-server/src/core/room-pool.ts", import.meta.url)),
    ]);
  try {
    hot.write(0);
    const old = (await hot.load(
        0,
        0,
      )) as typeof import("../../../game-server/src/core/room-pool.ts"),
      before = old.createRoomAccess(f.context);
    const table = before.ensureTable(700000, 19, 7)!,
      owner = f.registry.roomPoolState;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      after = next.createRoomAccess(f.context);
    assert.notEqual(old.createRoomAccess, next.createRoomAccess);
    assert.equal(after.ensureTable(700000, 19, 7), table);
    assert.equal(before.ensureTable(700000, 19, 7), table);
    assert.equal(f.registry.roomPoolState, owner);
    assert.equal(f.made.length, 1);
    f.registry.removeTable(700000, 7, "holdem");
    assert.equal(after.ensureTable(700000, 19, 7), null);
    assert.equal(before.ensureTable(700000, 19, 7), null);
    assert.equal(f.made.length, 1);
    assert.equal(f.registry.roomPoolState, owner);
  } finally {
    hot.close();
  }
});
