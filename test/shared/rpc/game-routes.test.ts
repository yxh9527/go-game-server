import test from "node:test";
import assert from "node:assert/strict";
import { createGameRouteIndex, bindRoundGameRoute, loadGameRoutes } from "../../../shared/rpc/game-routes";
import { seedRooms } from "../../../cache/rpc/seed";
const row = (gameType, roomType, number, symbol) => ({
  gameType,
  roomType,
  number,
  symbol,
  state: 1,
  isFrozen: 0,
});

test("room configs resolve financial routes by gp_game.number", () => {
  const index = createGameRouteIndex([
    row(19, 19, 91001, "test_holdem"),
    row(1000, 50, 91002, "test_hundred_holdem"),
    row(1004, 61, 91003, "test_scratch_mj"),
    row(1004, 63, 91004, "test_scratch_queen"),
  ]);
  assert.equal(index.resolve(91001).number, 91001);
  assert.equal(index.resolve(91003).number, 91003);
  assert.equal(index.resolve(91004).number, 91004);
  assert.throws(
    () => index.resolve(91999),
    (error: any) => error.code === "GAME_ROUTE_MISSING",
  );
  assert.throws(() => {
    Object.assign(index.resolve(91001), { number: 19 });
  }, TypeError);
});

test("development room catalog keeps distinct gp_game numbers for every financial game variant", () => {
  const rooms = seedRooms(),
    zjh = new Map(
      rooms
        .filter((room) => room.game_type === 21 && room.room_type === 25)
        .map((room) => [room.play_mode, room.game_number]),
    ),
    variants = new Map<string, number>(),
    holdem = new Map<string, number>();
  for (const room of rooms)
    variants.set(
      `${room.game_type}:${room.room_type}:${room.play_mode}:${room.force_show_card}:${room.game_type === 20 && room.play_mode === 3 ? room.see_card_no : ""}`,
      room.game_number,
    );
  for (const room of rooms.filter((row) => row.game_type === 19 && row.room_type === 19))
    holdem.set(`${room.play_mode}:${room.force_show_card}`, room.game_number);
  assert.equal(variants.size, 56);
  assert.deepEqual([...holdem], [
    ["0:1", 91019],
    ["2:1", 93001],
    ["8:1", 93002],
    ["0:0", 93032],
    ["2:0", 93031],
  ]);
  assert.deepEqual(
    rooms
      .filter((room) => room.game_type === 20 && room.play_mode === 3)
      .map((room) => [room.see_card_no, room.game_number]),
    [
      [3, 91024],
      [4, 93033],
      [4, 93033],
      [3, 91024],
      [4, 93033],
      [4, 93033],
      [3, 91024],
      [3, 91024],
    ],
  );
  assert.deepEqual([...zjh], [
    [3, 91025],
    [2, 93022],
    [5, 93023],
  ]);
  assert.equal(new Set(variants.values()).size, 56);
});

test("duplicate numbers and malformed mappings fail while repeated categories and symbols are allowed", () => {
  const first = row(19, 19, 91001, "test_holdem");
  for (const records of [
    [first, row(1000, 50, 91001, "test_other")],
    [{ ...first, roomType: 0 }],
    [{ ...first, number: NaN }],
    [{ ...first, symbol: "" }],
    [{ ...first, state: undefined }],
    [{ ...first, roomType: true }],
    [{ ...first, number: "9e4" }],
  ]) {
    assert.throws(
      () => createGameRouteIndex(records),
      (error: any) => error.code === "GAME_ROUTE_INVALID",
    );
  }
  const variants = createGameRouteIndex([
    row(21, 25, 91025, "ctjh"),
    row(21, 25, 93022, "ctjh"),
    row(21, 25, 93023, "ctjh"),
  ]);
  assert.equal(variants.resolve(93022).number, 93022);
  const frozen = createGameRouteIndex([{ ...first, isFrozen: 1 }]);
  assert.throws(
    () => frozen.resolve(91001),
    (error: any) => error.code === "GAME_FROZEN",
  );
});

test("replacing the route snapshot cannot mutate an already-bound round route", () => {
  const config = { game_type: 19, room_type: 19, game_number: 91001 },
    round = {};
  const old = createGameRouteIndex([row(19, 19, 91001, "test_old")]);
  const next = createGameRouteIndex([row(19, 19, 91001, "test_new")]);
  assert.equal(bindRoundGameRoute(round, old, config).number, 91001);
  assert.equal(bindRoundGameRoute(round, next, config).number, 91001);
  assert.equal(bindRoundGameRoute({}, next, config).number, 91001);
  assert.throws(
    () => bindRoundGameRoute(round, next, { ...config, game_number: 91002 }),
    /different game/,
  );
});

test("production loads the trusted catalogue once and dev performs no external lookup", async () => {
  let calls = 0;
  const rpc = {
    lobby: {
      async listFinanceGames() {
        calls++;
        return [row(19, 19, 91001, "test_holdem")];
      },
    },
  };
  assert.equal(await loadGameRoutes({ env: "dev", rpc }), null);
  assert.equal(calls, 0);
  const index = await loadGameRoutes({ env: "prod", rpc });
  assert.equal(index.resolve(91001).number, 91001);
  assert.equal(index.resolve(91001).number, 91001);
  assert.equal(calls, 1);
  await assert.rejects(() => loadGameRoutes({ env: "prod", rpc: { lobby: {} } }), /unavailable/);
});
