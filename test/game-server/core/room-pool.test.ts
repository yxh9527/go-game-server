import type { RoomConfig, RoomState } from "../../../shared/types";
import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry } from "../../../game-server/src/registry";
import { HoldemGame } from "../../../game-server/src/games/holdem/HoldemGame";
import { ZjhGame } from "../../../game-server/src/games/zjh/ZjhGame";
import * as roomPoolModule from "../../../game-server/src/core/room/pool";
import { createRoomPool } from "../../../game-server/src/core/room/pool";
import {
  ROOM_LIFETIME_MS,
  capacitySnapshot,
  expansionCount,
  initializeLifetime,
  isExpired,
} from "../../../game-server/src/core/room/lifecycle";
import {
  setRobotPolicyProvider,
  parseRobotPolicy,
} from "../../../game-server/src/core/robot/policy";

function fixture() {
  const registry = createRegistry();
  const game = new HoldemGame();
  const pool = createRoomPool({ registry }, () => game);
  const cfg: RoomConfig = { game_room_config_id: 70, room_type: 19, play_mode: 0, room_index: 0 };
  const fill = (table, count = 7) => {
    table.members = Array.from({ length: count }, (_, pos) => ({
      uid: table.roomId * 10 + pos,
      pos,
      point: 100,
      bot: pos > 0,
    }));
  };
  return { registry, game, pool, cfg, fill };
}

test("room lifetime remains anchored to creation in an empty room", () => {
  const table: RoomState = { createdAt: 1000 };
  initializeLifetime(table, 5000);
  assert.equal(table.expiresAt, 1000 + ROOM_LIFETIME_MS);
  assert.equal(isExpired(table, table.expiresAt - 1), false);
  initializeLifetime(table, 9000);
  assert.equal(table.createdAt, 1000);
  assert.equal(isExpired(table, table.expiresAt), true);
});

test("80 percent means full rooms, not the percentage of occupied chairs", () => {
  const tables = Array.from({ length: 5 }, () => ({
    members: Array.from({ length: 6 }, (_, pos) => ({ pos })),
  }));
  assert.equal(capacitySnapshot(tables, () => 7).occupied, 30);
  assert.equal(
    expansionCount(tables, () => 7),
    0,
    "30/35 occupied but no full room",
  );
  for (let n = 0; n < 4; n += 1) tables[n].members.push({ pos: 6 });
  assert.equal(capacitySnapshot(tables, () => 7).fullRooms, 4);
  assert.equal(
    expansionCount(tables, () => 7),
    1,
  );
  const hundred = Array.from({ length: 100 }, (_, n) => (n < 80 ? tables[0] : { members: [] }));
  assert.equal(
    expansionCount(hundred, () => 7),
    5,
  );
  assert.equal(
    expansionCount(hundred.slice(0, 21), () => 7),
    2,
    "ceil(21 * 5%)",
  );
});

test("expansion creates empty standby rooms without resetting existing lifetimes", () => {
  const { pool, cfg, fill, registry } = fixture();
  for (let n = 0; n < 5; n += 1) {
    const table = pool.create(700000 + n, 19, 1, cfg, false, 1000);
    fill(table, n < 4 ? 7 : 0);
  }
  const created = pool.expand(2000);
  assert.equal(created.length, 1);
  assert.equal(created[0].roomId, 700005);
  assert.deepEqual(created[0].members, []);
  assert.deepEqual(created[0].observers, []);
  assert.equal(created[0].phase, "idle");
  assert.equal(created[0].standby, true);
  assert.equal(created[0].expiresAt, 2000 + ROOM_LIFETIME_MS);
  assert.equal(registry.getTable(700000, 1, "holdem").createdAt, 1000);
  assert.equal(pool.expand(3000).length, 0, "empty reserves lower the full-room ratio");
});

test("room pools stay separate by agent and configuration and skip expired rooms", () => {
  const { pool, cfg, fill } = fixture();
  fill(pool.create(700000, 19, 1, cfg, false, 1000));
  pool.create(700000, 19, 2, cfg, false, 1000);
  pool.create(710000, 19, 1, { ...cfg, game_room_config_id: 71 }, false, 1000);
  const created = pool.expand(2000);
  assert.equal(created.length, 1);
  assert.equal(created[0].agentId, 1);
  assert.equal(created[0].cfg.game_room_config_id, 70);
  assert.equal(pool.expand(2000 + ROOM_LIFETIME_MS).length, 0);
  assert.deepEqual(pool.list(1, 2000 + ROOM_LIFETIME_MS), []);
});

test("allocation reuses standby rooms and never revives an expired room identity", async () => {
  const { pool, cfg, fill, registry, game } = fixture();
  const first = pool.allocate(1, cfg, 0, 1000);
  const table = registry.getTable(first.roomId, 1, "holdem");
  assert.deepEqual(table.members, []);
  assert.equal(pool.allocate(1, cfg, 0, 1500).roomId, first.roomId);
  fill(table);
  const reserve = pool.expand(2000)[0];
  assert.equal(pool.allocate(1, cfg, 0, 2000).roomId, reserve.roomId);
  registry.removeTable(table.roomId, 1, "holdem");
  registry.removeTable(reserve.roomId, 1, "holdem");
  const reloaded = roomPoolModule;
  const next = reloaded.createRoomPool({ registry }, () => game).allocate(1, cfg, 0, 3000);
  assert.equal(next.roomId, 700002);
  assert.equal(next.expiresAt, 3000 + ROOM_LIFETIME_MS);
});

test("a returning player keeps their full table even when another table has space", () => {
  const { pool, cfg, fill } = fixture();
  const full = pool.create(700001, 19, 1, cfg, false, 1000);
  fill(full);
  pool.create(700000, 19, 1, cfg, false, 1000);
  const uid = full.members[0].uid;
  assert.equal(pool.allocate(1, cfg, 0, 2000, { userId: uid }).roomId, full.roomId);
  assert.equal(pool.allocate(1, cfg, 0, 2000, { userId: uid + 1 }).roomId, 700000);
});

test("allocation groups by the game's effective default play mode", () => {
  const registry = createRegistry();
  const game = new ZjhGame();
  const pool = createRoomPool({ registry }, () => game);
  const cfg: RoomConfig = { game_room_config_id: 71, room_type: 25, play_mode: 0 };
  const first = pool.allocate(1, cfg, 0);
  assert.equal(first.playMode, 3);
  assert.equal(pool.allocate(1, cfg, 0).roomId, first.roomId);
  assert.equal(registry.tables.size, 1);
});

test("mode=on allocates independent seat rooms and never packs a second human", () => {
  const { pool, cfg, registry } = fixture();
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "on" }));
  try {
    const first = pool.allocate(1, cfg, 0, 1000, { userId: 101 });
    assert.equal(first.humanPeople, 0);
    const table = registry.getTable(first.roomId, 1, first.gameId);
    assert.ok(table);
    table.members = [
      { uid: 101, pos: 0, point: 100, bot: false },
      { uid: 900001, pos: 1, point: 100, bot: true },
      { uid: 900002, pos: 2, point: 100, bot: true },
    ];
    assert.equal(
      pool.allocate(1, cfg, 0, 1500, { userId: 101 }).roomId,
      first.roomId,
      "same human may reclaim their table",
    );
    const second = pool.allocate(1, cfg, 0, 2000, { userId: 202 });
    assert.notEqual(second.roomId, first.roomId, "second human gets an independent table");
    assert.equal(second.humanPeople, 0);
    const secondTable = registry.getTable(second.roomId, 1, second.gameId);
    secondTable.members = [{ uid: 202, pos: 0, point: 100, bot: false }];
    const botOnly = pool.create(first.roomId + 50, 19, 1, cfg, true, 2500);
    botOnly.members = Array.from({ length: 3 }, (_, pos) => ({
      uid: 900010 + pos,
      pos,
      point: 100,
      bot: true,
    }));
    const third = pool.allocate(1, cfg, 0, 3000, { userId: 303 });
    assert.equal(third.roomId, botOnly.roomId, "human may join a bot-only table");
  } finally {
    setRobotPolicyProvider(null);
  }
});

test("agent overrides control table allocation without mixing agents", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "on", agents: { 2: "off" } }));
  const { pool, cfg, registry } = fixture();
  for (const agentId of [1, 2]) {
    const first = pool.allocate(agentId, cfg, 0, 1000, { userId: 101 });
    const table = registry.getTable(first.roomId, agentId, first.gameId);
    table.members = [{ uid: 101, pos: 0, point: 100 }];
    const second = pool.allocate(agentId, cfg, 0, 2000, { userId: 202 });
    assert.equal(second.roomId === first.roomId, agentId === 2);
  }
});

test("mode=off still packs humans onto the same seat table when seats remain", () => {
  const { pool, cfg, fill, registry } = fixture();
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off" }));
  try {
    const first = pool.allocate(1, cfg, 0, 1000, { userId: 101 });
    const table = registry.getTable(first.roomId, 1, "holdem");
    fill(table, 3);
    assert.equal(pool.allocate(1, cfg, 0, 2000, { userId: 202 }).roomId, first.roomId);
  } finally {
    setRobotPolicyProvider(null);
  }
});

test("fixed server slots allocate disjoint room indexes and skip reserved identities after restart", async () => {
  const cfg: RoomConfig = { game_room_config_id: 70, room_type: 19, play_mode: 0, room_index: 0 };
  const values = new Map();
  const redis = {
    async incrby(key, step) {
      const value = (values.get(key) || 0) + step;
      values.set(key, value);
      return value;
    },
  };
  const make = (slot) => {
    const registry = createRegistry();
    const pool = createRoomPool(
      {
        registry,
        bus: { redis },
        config: { game_server_instance_slot: slot, game_server_instance_count: 2 },
      },
      () => new HoldemGame(),
    );
    return { registry, pool };
  };
  const first = make(0),
    second = make(1);
  await first.pool.prepareIndices(1, cfg);
  await second.pool.prepareIndices(1, cfg);
  const a = first.pool.allocate(1, cfg, 0),
    b = second.pool.allocate(1, cfg, 0);
  assert.equal(a.roomId, 700000);
  assert.equal(b.roomId, 700001);
  assert.equal(a.roomIndex % 2, 0);
  assert.equal(b.roomIndex % 2, 1);
  assert.notEqual(a.roomId, b.roomId);
  assert.equal(
    second.pool.allocate(1, { ...cfg, room_index: b.roomIndex }, b.roomIndex).roomId,
    b.roomId,
  );
  const restarted = make(1);
  await restarted.pool.prepareIndices(1, cfg);
  assert.equal(
    restarted.pool.allocate(1, cfg, 0).roomId,
    700257,
    "reserved IDs from lost process must never be reused",
  );
});

test("configuration indexes recycle closed rooms without interrupting other pools", () => {
  const { pool, cfg, fill, registry, game } = fixture();
  fill(pool.create(709999, 19, 1, cfg));
  fill(pool.create(710000, 19, 1, { ...cfg, game_room_config_id: 71 }));
  const errors = [];
  const next = createRoomPool(
    { registry, log: { error: (...args) => errors.push(args) } },
    () => game,
  );
  const created = next.expand();
  assert.deepEqual(
    created.map((table) => table.roomId),
    [700000, 710001],
  );
  assert.equal(errors.length, 0);
});
