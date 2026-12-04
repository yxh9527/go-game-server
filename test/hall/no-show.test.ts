import assert from "node:assert/strict";
import test from "node:test";
import { seedRooms } from "../../cache/rpc/seed";
import { createRoomLogic } from "../../hall/src/rooms";
import * as decode from "../../hall/src/decode";

const rooms = createRoomLogic(decode);
test("no-show tiers have distinct keys and cannot select a forced-show or unsupported tier", () => {
  const rows = seedRooms();
  const selected = rooms.filterRooms(rows, { gameType: 19, playMode: 0, forceShowCard: false });
  assert.deepEqual(
    selected.map((r) => r.game_room_config_id),
    [1924, 1925, 1926],
  );
  const holdem = rows.filter((r) => r.room_type === 19);
  assert.equal(new Set<any>(holdem.map((r) => JSON.parse(r.payload).key)).size, holdem.length);
  for (const row of selected) {
    const payload = JSON.parse(row.payload);
    const found = rooms.findRoom(rows, payload);
    assert.equal(found.game_room_config_id, row.game_room_config_id);
    const enter = rooms.enterRoomPayload(found, { ...payload, carryMin: 0 }, {});
    assert.equal(enter.key, payload.key);
    assert.equal(enter.carryMin, row.carry_min);
    assert.equal(enter.forceShowCard, false);
  }
  for (const params of [
    { gameRoomConfigId: 70, forceShowCard: false },
    { roomType: 19, forceShowCard: false, playMode: 7 },
    { roomType: 19, forceShowCard: false, smallBlind: 123, bigBlind: 456 },
    { gameRoomConfigId: 99999 },
  ])
    assert.equal(rooms.findRoom(rows, params), null);
});
