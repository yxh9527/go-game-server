import assert from "node:assert/strict";
import test from "node:test";
import * as setup from "../../../game-server/src/core/seat-admission.ts";
import type {
  SeatBaseTable,
  SeatConfigGame,
  SeatGameSettings,
  SeatRoomRow,
} from "../../../game-server/src/core/seat-config-types.ts";
import type { SeatFundingMember } from "../../../game-server/src/core/seat-funding-types.ts";
import { SeatGame } from "../../../game-server/src/core/SeatGame.ts";
import { roomRuntimeFixture } from "../../fixtures/hot-room-runtime.mts";

function fixture() {
  const config: SeatGameSettings = {
    id: "demo",
    kind: "normal",
    roomTypes: [19],
    defaultCarryMin: 500,
    maxPeople: 7,
    minPeople: 2,
  };
  const row: SeatRoomRow = { carry_min: "100", game_room_config_id: 70 };
  const base: SeatBaseTable = {
    gameId: config.id,
    kind: config.kind,
    roomId: 700000,
    roomType: 19,
    cfg: row,
    config,
  };
  const game: SeatConfigGame = {
    config,
    extraTableFields: () => ({}),
    roomPolicy: setup.roomPolicy,
    defaultBuyIn: setup.defaultBuyIn,
  };
  return { config, row, base, game };
}

test("room creation applies game additions after shared defaults and retains original configuration and member references across replacement", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  const member: SeatFundingMember = { uid: 42, point: 250, pos: 2 },
    members = [member];
  const policy = { maxPeople: 5, gameStartNum: 4 };
  f.game.extraTableFields = (row) => {
    assert.equal(row, f.row);
    return { members, carryMin: 250, roomRules: policy, customSetting: { enabled: true } };
  };
  try {
    runtime.write(0);
    const old = (await runtime.load("core/seat-admission.ts", 0)) as typeof setup;
    const table = old.createTable(f.game, f.base, f.row);
    const stats = table.roomFeatures!;
    assert.equal(table.cfg, f.row);
    assert.equal(table.config, f.config);
    assert.equal(table.members, members);
    assert.equal(table.members[0], member);
    assert.equal(table.roomRules, policy);
    assert.equal(table.carryMin, 250);
    assert.equal(table.expiresAt - table.createdAt, 28800000);
    assert.equal(Object.hasOwn(table, "customSetting"), true);
    runtime.write(1);
    const next = (await runtime.load("core/seat-admission.ts", 1)) as typeof setup;
    assert.equal(next.maxPeople(f.game, table), 5);
    assert.equal(next.minPeople(f.game, table), 4);
    assert.equal(next.buyIn(f.game, table, { wallet: 300 }), 250);
    assert.equal(table.roomFeatures, stats);
    assert.equal(table.members[0], member);
  } finally {
    runtime.close();
  }
});

test("room minimum conversion retains zero, null and invalid-value behavior and buy-in sizing still calls the current game hook", () => {
  const f = fixture();
  for (const [value, expected] of [
    [0, 0],
    [null, 500],
    [undefined, 500],
    ["invalid", 0],
    [-1, 0],
    ["1250", 1250],
  ] as const) {
    const row: SeatRoomRow = { carry_min: value };
    const table = setup.createTable(f.game, { ...f.base, cfg: row }, row);
    assert.equal(table.carryMin, expected);
    assert.equal(setup.defaultBuyIn(table), Math.max(1, expected));
  }
  const table = setup.createTable(f.game, f.base, f.row);
  f.game.defaultBuyIn = () => 400;
  assert.equal(setup.buyIn(f.game, table, { wallet: 300 }), 300);
  assert.equal(setup.buyIn(f.game, table, { wallet: 600 }), 400);
  assert.equal(setup.buyIn(f.game, table, { wallet: -10 }), 0);
  assert.equal(setup.buyIn(f.game, table, {}), 0);
  f.game.roomPolicy = () => ({ maxPeople: 0, gameStartNum: 0 });
  assert.equal(setup.maxPeople(f.game, table), 7);
  assert.equal(setup.minPeople(f.game, table), 2);
});

test("the strict SeatGame constructor keeps configuration identity and leaves new rooms suspended until a human enters", () => {
  const f = fixture(),
    game = new SeatGame(f.config);
  const row = { carry_min: 100 };
  const a = game.createTable(700000, 19, row),
    b = game.createTable(700001, 19, row);
  assert.equal(game.config, f.config);
  assert.equal(a.config, f.config);
  assert.equal(a.cfg, row);
  assert.equal(a.phase, "idle");
  assert.equal(typeof a.suspendedAt, "number");
  assert.notEqual(a.members, b.members);
  assert.notEqual(a.roomFeatures, b.roomFeatures);
  assert.equal(a.roomFeatures!.players.size, 0);
  assert.equal(a.currentInning, 0);
});
