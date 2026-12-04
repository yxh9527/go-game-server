import type { RoomConfig, GameRuntime } from "../../shared/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { temporaryRedis } from "../fixtures/temporary-redis.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { HoldemGame } from "../../game-server/src/games/holdem/HoldemGame.ts";
import { createRoomPool } from "../../game-server/src/core/room-pool.ts";

test("global Redis room indexes survive concurrent scale-out, legacy reservations, restart and draining", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const game = new HoldemGame(),
    cfg: RoomConfig = { game_room_config_id: 70, room_type: 19, play_mode: 0 };
  await redis.set("gogame:room-index:17:holdem:70:0:2", 128);
  await redis.set("gogame:room-index:17:holdem:70:1:2", 256);
  const create = () => {
    const runtime: GameRuntime = {
      config: { game_server_directory: true, game_server_legacy_index_count: 2 },
      registry: createRegistry(),
      bus: { redis },
    };
    return { runtime, pool: createRoomPool(runtime, () => game) };
  };
  const instances = Array.from({ length: 3 }, create);
  await Promise.all(instances.map((instance) => instance.pool.prepareIndices(17, cfg)));
  const rooms = instances.map((instance) => instance.pool.allocate(17, cfg, 0));
  assert.equal(new Set<any>(rooms.map((room) => room.roomId)).size, 3);
  assert.ok(
    rooms.every((room) => room.roomIndex > 511),
    "v2 skips every index reserved by legacy slots",
  );
  const first = instances[0].runtime.registry.getTable(rooms[0].roomId, 17, "holdem");
  const fourth = create();
  await fourth.pool.prepareIndices(17, cfg);
  const extra = fourth.pool.allocate(17, cfg, 0);
  assert.ok(!rooms.some((room) => room.roomId === extra.roomId));
  assert.equal(instances[0].runtime.registry.getTable(first.roomId, 17, "holdem"), first);
  const restarted = create();
  await restarted.pool.prepareIndices(17, cfg);
  assert.ok(restarted.pool.allocate(17, cfg, 0).roomId > extra.roomId);
  first.members = Array.from({ length: 7 }, (_, pos) => ({ uid: 100 + pos, pos, point: 100 }));
  instances[0].runtime.gameServerDraining = true;
  assert.deepEqual(instances[0].pool.expand(), []);
  const group = await redis.get("gogame:room-index:v2:17:holdem:70");
  assert.equal(Number(group), 1152);
});
