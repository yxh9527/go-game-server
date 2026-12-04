import assert from "node:assert/strict";
import test from "node:test";
import * as decode from "../../hall/src/decode.ts";
import { createRoomLogic } from "../../hall/src/rooms.ts";
import { publicHundredWsHost, publicWsHost } from "../../hall/src/web.ts";
import { seedRooms } from "../../cache/rpc/seed.ts";

const rooms = createRoomLogic(decode);

test("hundred catalogs honor native subgame and explicit room type filters", () => {
  const rows = seedRooms();
  for (const [subGameType, roomType] of [
    [1, 50],
    [2, 51],
    [3, 52],
  ]) {
    const selected = rooms.filterRooms(rows, {
      gameType: "1000",
      subGameType: String(subGameType),
    });
    assert.equal(selected.length, 5);
    assert.ok(selected.every((row) => row.room_type === roomType));
    assert.deepEqual(rooms.filterRooms(rows, { gameType: 1000, roomType }), selected);
  }
  assert.equal(rooms.filterRooms(rows, { gameType: 1000, subGameType: 0 }).length, 17);
  assert.equal(rooms.filterRooms(rows, { gameType: 1000, subGameType: 4 }).length, 1);
});
test("hundred Blackjack has its own category, mode zero and ordinary Blackjack host", () => {
  const rows = seedRooms(),
    list = rooms.filterRooms(rows, { gameType: 1000, roomType: 60 });
  assert.equal(list.length, 1);
  assert.equal(list[0].game_room_config_id, 6001);
  assert.equal(list[0].play_mode, 0);
  assert.equal(rooms.findRoom(rows, JSON.parse(list[0].payload)), list[0]);
  const host = rooms.hundredHostRoom(rows, 60);
  assert.equal(host.room_type, 31);
  assert.equal(host.play_mode, 0);
  assert.equal(
    rooms.hundredHostRoom(
      rows.filter((row) => row.room_type !== 31),
      60,
    ),
    null,
  );
});

test("hundred Mahjong lists only Mahjong and selects a four-person speed Mahjong spectator host", () => {
  const rows = seedRooms(),
    list = rooms.filterRooms(rows, { gameType: 1000, subGameType: 5 });
  assert.equal(list.length, 1);
  assert.equal(list[0].room_type, 62);
  assert.equal(list[0].game_room_config_id, 6201);
  assert.equal(list[0].play_mode, 0);
  assert.equal(rooms.findRoom(rows, JSON.parse(list[0].payload)), list[0]);
  assert.equal(rooms.findRoom(rows, { roomType: 62, playMode: 0 }), list[0]);
  assert.equal(rooms.findRoom(rows, { roomType: 62, playMode: 1 }), list[0]);
  assert.equal(rooms.findRoom(rows, { roomType: 62, playMode: 2 }), null);
  assert.deepEqual(rooms.filterRooms(rows, { gameType: 1000, roomType: 62 }), list);
  const host = rooms.hundredHostRoom(rows, 62);
  assert.equal(host.room_type, 26);
  assert.equal(host.play_mode, 0);
  assert.equal(JSON.parse(host.payload).maxPeople, 4);
  assert.equal(
    rooms.hundredHostRoom(
      rows.filter((row) => row.room_type !== 26),
      62,
    ),
    null,
  );
  assert.equal(rooms.hundredHostRoom([{ ...host, payload: "{" }], 62), null);
});
test("hundred Niuniu lists five modes and uses the ordinary four-card Niuniu host", () => {
  const rows = seedRooms();
  const list = rooms.filterRooms(rows, { gameType: 1000, roomType: 52 });
  assert.deepEqual(
    list.map((row) => row.play_mode),
    [1, 2, 3, 4, 5],
  );
  for (const row of list) {
    const payload = JSON.parse(row.payload);
    assert.equal(payload.roomType, 52);
    assert.equal(payload.hundredGame, 1);
    assert.equal(rooms.findRoom(rows, payload), row);
  }
  const host = rooms.hundredHostRoom(rows, 52);
  assert.equal(host.room_type, 24);
  assert.equal(host.play_mode, 3);
  assert.equal(host.see_card_no, 4);
  const payloadOnly = { ...host };
  delete payloadOnly.see_card_no;
  assert.equal(rooms.hundredHostRoom([payloadOnly], 52), payloadOnly);
  assert.equal(
    rooms.hundredHostRoom(
      rows.filter((row) => row.room_type !== 24),
      52,
    ),
    null,
  );
});

test("hundred Jinhua lists five native modes and selects its ordinary Jinhua host", () => {
  const rows = seedRooms();
  const hundred = rooms.filterRooms(rows, { gameType: 1000 }).filter((row) => row.room_type === 51);
  assert.deepEqual(
    hundred.map((row) => row.play_mode),
    [1, 2, 3, 4, 5],
  );
  for (const row of hundred) {
    const payload = JSON.parse(row.payload);
    assert.equal(payload.hundredGame, 1);
    assert.equal(payload.roomType, 51);
    assert.equal(rooms.findRoom(rows, payload), row);
  }
  const host = rooms.hundredHostRoom(rows, 51);
  assert.equal(host.room_type, 25);
  assert.equal(host.play_mode, 3);
  assert.equal(
    rooms.hundredHostRoom(
      rows.filter((row) => row.room_type !== 25),
      51,
    ),
    null,
  );
});

test("hundred Holdem lists all five modes and selects a configured ordinary host", () => {
  const rows = seedRooms();
  const hundred = rooms.filterRooms(rows, { gameType: 1000 }).filter((row) => row.room_type === 50);
  assert.deepEqual(
    hundred.map((row) => row.play_mode),
    [1, 2, 3, 4, 5],
  );
  for (const row of hundred) {
    const payload = JSON.parse(row.payload);
    assert.equal(payload.hundredGame, 1);
    assert.equal(payload.roomClassification, 0);
    assert.equal(payload.key, `50/0/0/false/${row.play_mode}/0/0/0/0`);
    assert.equal(rooms.findRoom(rows, payload), row);
  }
  const host = rooms.hundredHostRoom(rows);
  assert.equal(host.room_type, 19);
  assert.equal(host.play_mode, 0);
  assert.equal(host.game_room_config_id, 70);
  assert.equal(rooms.hundredHostRoom(hundred), null, "never fabricate a host configuration");
  assert.equal(rooms.hundredHostRoom([{ ...host, state: 0 }]), null);
});

test("blackjack lobby keeps four ordinary tiers and the documented casino mode", () => {
  const rows = seedRooms();
  const blackjack = rooms.filterRooms(rows, { gameType: 31 });
  assert.equal(blackjack.length, 5);
  assert.equal(rooms.filterRooms(rows, { gameType: 31, playMode: 0 }).length, 4);
  const casino = rooms.filterRooms(rows, { gameType: 31, playMode: 1 });
  assert.equal(casino.length, 1);
  assert.equal(casino[0].game_room_config_id, 3110);
  const p = JSON.parse(casino[0].payload);
  assert.equal(p.key, "31/1/100/4/0");
  assert.equal(p.playMode, 1);
  assert.equal(p.maxPeople, 5);
  const selected = rooms.findRoom(rows, p);
  assert.equal(selected, casino[0]);
  const entered = rooms.enterRoomPayload(selected, p, {});
  assert.equal(entered.gameRoomConfigId, 3110);
  assert.equal(entered.playMode, 1);
  assert.equal(entered.key, p.key);
});
const rows = [
  {
    game_type: 19,
    room_type: 19,
    game_room_config_id: 70,
    play_mode: 0,
    room_index: 0,
    small_blind: 10,
    big_blind: 20,
    force_show_card: 1,
    state: 1,
    sort_index: 1,
  },
  {
    game_type: 1002,
    room_type: 58,
    game_room_config_id: 5803,
    play_mode: 0,
    room_index: 1,
    small_blind: 0,
    big_blind: 0,
    force_show_card: 0,
    state: 1,
    sort_index: 1,
  },
];

test("filter rooms by gameType", () => {
  const texas = rooms.filterRooms(rows, { gameType: 19, forceShowCard: 1 });
  assert.equal(texas.length, 1);
  assert.equal(texas[0].game_room_config_id, 70);
});

test("find room by blinds and return enter payload", () => {
  const row = rooms.findRoom(rows, {
    gameType: 19,
    roomType: 19,
    smallBlind: 10,
    bigBlind: 20,
    playMode: 0,
  });
  assert.equal(row.game_room_config_id, 70);
  const payload = rooms.enterRoomPayload(
    row,
    { roomType: 19 },
    { game_server: "127.0.0.1:11041", hundred_server: "127.0.0.1:11041" },
  );
  assert.equal(payload.roomId, rooms.assignRoomId(row));
  assert.equal(payload.roomType, 19);
  assert.equal(payload.domain, "127.0.0.1:11041");
  assert.equal(payload.hundredDomain, "127.0.0.1:11041");
  assert.equal(payload.playMode, 0);
  assert.equal(payload.smallBlind, 10);
});

test("hundred rooms keep hundredDomain", () => {
  const row = {
    game_type: 50,
    room_type: 50,
    game_room_config_id: 1,
    play_mode: 1,
    room_index: 0,
    small_blind: 0,
    big_blind: 0,
    force_show_card: 0,
  };
  const payload = rooms.enterRoomPayload(
    row,
    { roomType: 50 },
    { game_server: "127.0.0.1:11041", hundred_server: "127.0.0.1:11041" },
  );
  assert.equal(payload.hundredDomain, "127.0.0.1:11041");
});

test("ordinary games retain a separate hundred endpoint and fall back to the shared server", () => {
  for (const roomType of [19, 25, 58, 101]) {
    const row = { room_type: roomType, game_room_config_id: 70 };
    assert.equal(
      rooms.enterRoomPayload(
        row,
        {},
        { game_server: "room.example:443", hundred_server: "hundred.example:443" },
      ).hundredDomain,
      "hundred.example:443",
    );
    assert.equal(
      rooms.enterRoomPayload(row, {}, { game_server: "room.example:443" }).hundredDomain,
      "room.example:443",
    );
  }
});

test("dev public ws host rewrites lobby.localhost to www.localhost", () => {
  const host = publicWsHost(
    { headers: { host: "lobby.localhost:11042" } },
    { game_server: "127.0.0.1:11041" },
    "dev",
  );
  assert.equal(host, "www.localhost:11042");
  assert.equal(
    publicHundredWsHost({ headers: { host: "lobby.localhost:11042" } }, {}, "dev"),
    "hundred.localhost:11042",
  );
});
