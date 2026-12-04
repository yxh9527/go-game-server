import assert from "node:assert/strict";
import test from "node:test";
import { createRoomLogic } from "../../hall/src/rooms.ts";
import * as decode from "../../hall/src/decode.ts";
import type {
  HallSelectionRow,
  HallRoomSelectors,
  HallEnterRoomPayload,
} from "../../hall/src/room-selection-types.ts";
import { hallRoomFixture } from "../fixtures/hot-hall-rooms.mts";

const logic = createRoomLogic(decode);
const room = (patch: HallSelectionRow = {}) => ({
  game_type: 19,
  room_type: 19,
  game_room_config_id: 70,
  room_index: 0,
  play_mode: 0,
  small_blind: 5,
  big_blind: 10,
  carry_min: 500,
  state: 1,
  force_show_card: 0,
  ...patch,
});

test("room selector contracts retain the selected row subtype and unknown inputs while entry IDs and flags have concrete types", () => {
  const row = { ...room(), marker: { original: true } },
    rows = [row];
  const selected = logic.findRoom(rows, { gameRoomConfigId: "70", roomType: "19" });
  assert.equal(selected, row);
  const marker: { original: boolean } = selected!.marker;
  assert.equal(marker.original, true);
  const selectors: HallRoomSelectors = { roomIndex: "3", playMode: { unvalidated: true } };
  const response: HallEnterRoomPayload = logic.enterRoomPayload(row, selectors, {
    game_server: "game.example",
    game_shield: { unvalidated: true },
  });
  const id: number = response.roomId,
    flag: boolean = response.forceShowCard;
  assert.equal(id, 700000);
  assert.equal(flag, false);
  assert.equal(response.roomIndex, 3);
  assert.deepEqual(response.shield, { unvalidated: true });
  const verify = () => {
    // @ts-expect-error Raw request selectors are not validated numbers.
    const index: number = selectors.roomIndex;
    // @ts-expect-error Existing configured shield values are passed through.
    const shield: string = response.shield;
    // @ts-expect-error The decoding capability must supply callable numeric conversion.
    createRoomLogic({ num: 42, truthy: decode.truthy });
    void index;
    void shield;
  };
  void verify;
});

test("canonical hundred selection and soft ordinary room indexes preserve references and do not reorder source rows", () => {
  const rows = [
      room({
        game_type: 1000,
        room_type: 58,
        game_room_config_id: 5802,
        play_mode: 0,
        sort_index: 2,
      }),
      room({
        game_type: 1000,
        room_type: 58,
        game_room_config_id: 5801,
        play_mode: 0,
        sort_index: 1,
      }),
      room({
        game_type: 1000,
        room_type: 58,
        game_room_config_id: 5803,
        play_mode: 1,
        sort_index: 3,
      }),
    ],
    before = structuredClone(rows);
  const filtered = logic.filterRooms(rows, {
    gameType: "1000",
    roomType: "58",
    playMode: "undefined",
  });
  assert.deepEqual(filtered, [rows[1], rows[2]]);
  assert.equal(
    logic.findRoom(rows, { roomType: 58, playMode: 0, gameRoomConfigId: 5802 }),
    rows[1],
  );
  assert.equal(logic.findRoom(rows, { roomType: 58, playMode: 0, roomIndex: 99 }), null);
  for (const playMode of ["", null, "null", "undefined"])
    assert.equal(logic.filterRooms(rows, { gameType: 1000, playMode }).length, 2);
  const ordinary = [room({ room_index: 0 }), room({ game_room_config_id: 71, room_index: 1 })];
  assert.equal(logic.findRoom(ordinary, { roomType: 19, roomIndex: 1 }), ordinary[1]);
  assert.equal(logic.findRoom(ordinary, { roomType: 19, roomIndex: 99 }), ordinary[0]);
  assert.deepEqual(rows, before);
});

test("host payload interpretation and admission settings retain the original distinct JSON and column precedence", () => {
  const host = room({
    room_type: 24,
    play_mode: 3,
    see_card_no: undefined,
    payload: { qznn: { seeCardNo: 4 } },
    carry_min: 100,
  });
  assert.equal(logic.hundredHostRoom([host], 52), host);
  assert.equal(logic.hundredHostRoom([{ ...host, payload: "{" }], 52), null);
  const mahjong = room({ room_type: 26, payload: '{"maxPeople":"4"}' });
  assert.equal(logic.hundredHostRoom([mahjong], 62), mahjong);
  assert.equal(logic.hundredHostRoom([mahjong], 999), null);
  const config = room({
    room_type: 24,
    play_mode: 3,
    payload: '{"ante":"20","seeCardNo":"4","roomClassification":"3"}',
    ante: 0,
  });
  const entered = logic.enterRoomPayload(
    config,
    { roomIndex: "invalid" },
    { game_server: "main.example", hundred_server: "hundred.example" },
  );
  assert.equal(entered.ante, 0);
  assert.equal(entered.seeCardNo, 4);
  assert.equal(entered.roomClassification, 3);
  assert.equal(entered.roomIndex, 0);
  assert.equal(entered.hundredDomain, "hundred.example");
  assert.equal(
    logic.enterRoomPayload({ ...config, payload: { ante: 999 } }, {}, {}).roomClassification,
    2,
  );
  assert.throws(() => logic.enterRoomPayload({ ...config, payload: "null" }, {}, {}), TypeError);
  for (const roomType of [61, 63])
    assert.equal(
      logic.enterRoomPayload(
        room({ room_type: roomType }),
        {},
        { game_server: "main.example", hundred_server: "other.example" },
      ).hundredDomain,
      "main.example",
    );
});

test("real selection factory versions retain the old decode capability and row references while new calls use new decoding", async () => {
  const hot = hallRoomFixture(),
    rows = [room()],
    before = structuredClone(rows);
  try {
    hot.write(0);
    const old: typeof import("../../hall/src/rooms.ts") = await hot.load("rooms.ts", 0),
      first = old.createRoomLogic(decode);
    hot.write(1);
    const next: typeof import("../../hall/src/rooms.ts") = await hot.load("rooms.ts", 1),
      second = next.createRoomLogic({
        ...decode,
        truthy: (value) => value === "override" || decode.truthy(value),
      });
    assert.notEqual(first.findRoom, second.findRoom);
    assert.equal(first.findRoom(rows, { roomType: 19, forceShowCard: "override" }), rows[0]);
    assert.equal(second.findRoom(rows, { roomType: 19, forceShowCard: "override" }), null);
    assert.equal(first.findRoom(rows, { roomType: 19 }), rows[0]);
    assert.equal(second.findRoom(rows, { roomType: 19 }), rows[0]);
    assert.deepEqual(
      first.enterRoomPayload(rows[0], {}, {}),
      second.enterRoomPayload(rows[0], {}, {}),
    );
    assert.deepEqual(rows, before);
    assert.equal(hot.loader.stats().pendingEntries, 0);
  } finally {
    hot.close();
  }
});
