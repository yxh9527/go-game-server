import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRoomPool } from "../../../game-server/src/core/room-pool.ts";
import { createRegistry } from "../../../game-server/src/registry.ts";
import type {
  PoolGame,
  PoolRegistry,
  PoolRoomSummary,
  PoolRedis,
} from "../../../game-server/src/core/room-pool-types.ts";
import type { GameRuntime, RoomConfig } from "../../../shared/types.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

const config: RoomConfig = { game_room_config_id: 70, room_type: 19, play_mode: 0 };
const game: PoolGame = {
  id: "holdem",
  kind: "normal",
  maxPeople: () => 2,
  createTable(roomId, roomType, cfg) {
    return {
      roomId,
      roomType,
      cfg,
      gameId: "holdem",
      kind: "normal",
      playMode: Number(cfg.play_mode) || 0,
      members: [],
      observers: [],
      phase: "idle",
    };
  },
};
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => (resolve = done));
  return { promise, resolve };
};
function fixture(redis?: PoolRedis) {
  const registry = createRegistry(),
    errors: unknown[][] = [],
    runtime: GameRuntime = {
      registry,
      config: redis ? { game_server_directory: true } : {},
      bus: redis ? { redis } : undefined,
      log: { error: (...values: unknown[]) => errors.push(values) },
    };
  const pool = createRoomPool(runtime, () => game),
    owner = registry as unknown as PoolRegistry;
  return { registry, runtime, pool, owner, errors };
}

test("room-pool contracts expose concrete summaries and resident map entries while requested indexes remain unknown", () => {
  const f = fixture(),
    requested: unknown = "3";
  const summary: PoolRoomSummary = f.pool.allocate("7", config, requested, 1000);
  const roomId: number = summary.roomId;
  assert.equal(roomId, 700003);
  assert.equal(summary.leftTime, 8 * 3600);
  assert.equal(summary.maxPeople, 2);
  assert.equal(summary.totalPeople, 0);
  const table = f.registry.getTable(roomId, 7, "holdem");
  assert.ok(table);
  const createdAt = table.createdAt;
  f.pool.track(table as import("../../../game-server/src/core/room-pool-types.ts").PoolTable);
  assert.equal(table.createdAt, createdAt);
  assert.equal(f.owner.roomPoolState!.nextIndexes.get('[7,"holdem",70]'), 4);
  const verify = () => {
    // @ts-expect-error Converted room identities retain numeric result types.
    const id: string = summary.roomId;
    // @ts-expect-error Allocation state cannot hold string progress values.
    f.owner.roomPoolState!.nextIndexes.set("invalid", "4");
    // @ts-expect-error A game lookup must return actual room factory capabilities.
    createRoomPool(f.runtime, () => ({ id: "holdem", kind: "normal", createTable: 42 }));
    void id;
  };
  void verify;
});

test("real pool replacement joins one in-flight Redis range task and both versions retain monotonically allocated identities", async () => {
  const gate = deferred();
  let calls = 0;
  const requests: { script: string; keys: number; args: (string | number)[] }[] = [];
  const redis: PoolRedis = {
    incrby: async () => assert.fail("directory range uses its original Lua path"),
    async eval(script, keys, ...args) {
      calls++;
      requests.push({ script, keys, args });
      return gate.promise;
    },
  };
  const f = fixture(redis),
    hot = historyFixture([
      fileURLToPath(new URL("../../../game-server/src/core/room-pool.ts", import.meta.url)),
    ]);
  try {
    hot.write(0);
    const old: typeof import("../../../game-server/src/core/room-pool.ts") = await hot.load(0, 0),
      first = old.createRoomPool(f.runtime, () => game),
      pending = first.prepareIndices(7, config),
      owner = f.owner.roomPoolState!,
      task = owner.reservations!.get('[7,"holdem",70]');
    assert.ok(task);
    assert.equal(calls, 1);
    hot.write(1);
    const next: typeof import("../../../game-server/src/core/room-pool.ts") = await hot.load(0, 1),
      second = next.createRoomPool(f.runtime, () => game),
      joined = second.prepareIndices(7, config);
    assert.equal(f.owner.roomPoolState, owner);
    assert.equal(owner.reservations!.get('[7,"holdem",70]'), task);
    assert.equal(calls, 1);
    gate.resolve(128);
    await Promise.all([pending, joined]);
    assert.equal(owner.reservations!.size, 0);
    assert.deepEqual(owner.ranges!.get('[7,"holdem",70]'), { start: 0, end: 127 });
    const allocated = first.allocate(7, config, 0, 1000);
    const table = f.registry.getTable(allocated.roomId, 7, "holdem");
    assert.equal(second.allocate(7, config, 0, 2000).roomId, allocated.roomId);
    assert.equal(f.registry.getTable(allocated.roomId, 7, "holdem"), table);
    f.registry.removeTable(allocated.roomId, 7, "holdem");
    const replacement = second.allocate(7, config, 0, 3000);
    assert.equal(replacement.roomId, allocated.roomId + 1);
    assert.equal(first.wasAllocated(allocated.roomId, 19, 7, config), true);
    assert.equal(first.wasAllocated(replacement.roomId, 19, 7, config), true);
    assert.equal(calls, 1);
    assert.equal(requests[0].keys, 3);
    assert.equal(requests[0].args[0], "gogame:room-index:v2:7:holdem:70");
    assert.deepEqual(requests[0].args.slice(-2), [128, 2]);
  } finally {
    gate.resolve(128);
    hot.close();
  }
});

test("failed range reservations release the original pending entry without advancing progress or retrying automatically", async () => {
  let calls = 0,
    reply: unknown = "not a number";
  const f = fixture({
    incrby: async () => 0,
    async eval() {
      calls++;
      return reply;
    },
  });
  await assert.rejects(f.pool.prepareIndices(7, config), /Invalid room index reservation/);
  const owner = f.owner.roomPoolState!;
  assert.equal(owner.reservations!.size, 0);
  assert.equal(owner.nextIndexes.size, 0);
  assert.equal(owner.ranges!.size, 0);
  assert.equal(f.registry.tables.size, 0);
  assert.equal(calls, 1);
  reply = 128;
  await f.pool.prepareIndices(7, config);
  assert.equal(calls, 2);
  assert.equal(owner.nextIndexes.get('[7,"holdem",70]'), 0);
  await f.pool.prepareIndices(7, config);
  assert.equal(calls, 2, "confirmed unused range is reused");
  f.runtime.gameServerDraining = true;
  assert.deepEqual(f.pool.expand(2000), []);
  assert.equal(f.registry.tables.size, 0);
});

test("active pool partition changes and invalid room indexes fail without resetting original state or table lifetime", () => {
  const f = fixture(),
    summary = f.pool.allocate(7, config, 0, 1000),
    table = f.registry.getTable(summary.roomId, 7, "holdem"),
    owner = f.owner.roomPoolState!,
    range = owner.nextIndexes.get('[7,"holdem",70]');
  f.runtime.config = { game_server_instance_count: 2, game_server_instance_slot: 0 };
  assert.throws(() => createRoomPool(f.runtime, () => game), /partition changed/);
  assert.equal(f.owner.roomPoolState, owner);
  assert.equal(owner.partition, "0/1");
  assert.equal(owner.nextIndexes.get('[7,"holdem",70]'), range);
  assert.equal(f.registry.getTable(summary.roomId, 7, "holdem"), table);
  assert.equal(table!.createdAt, 1000);
  for (const index of [-1, 10000, 1.5, "invalid"])
    assert.throws(() => f.pool.allocate(7, config, index, 2000), /Invalid room index/);
  assert.equal(owner.nextIndexes.get('[7,"holdem",70]'), range);
  assert.equal(f.registry.tables.size, 1);
});
