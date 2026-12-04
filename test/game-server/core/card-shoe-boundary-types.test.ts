import test from "node:test";
import assert from "node:assert/strict";
import type {
  CardShoeEngine,
  CardShoeContext,
  CardShoeClockContext,
} from "../../../game-server/src/core/card-shoe-types.ts";
import type { CardShoeGame } from "../../../game-server/src/core/CardShoeGame.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";
import type {
  BaccaratTable,
  BaccaratSettings,
} from "../../../game-server/src/games/baccarat/types.ts";
import type {
  DragonTigerTable,
  DragonTigerSettings,
} from "../../../game-server/src/games/dragon-tiger/types.ts";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame.ts";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame.ts";
import * as baccaratEngine from "../../../game-server/src/games/baccarat/engine.ts";
import * as dragonTigerEngine from "../../../game-server/src/games/dragon-tiger/engine.ts";

const io: TableIO = { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} };

test("shared card-shoe engine and context contracts preserve each concrete table rather than widening to RoomState", () => {
  const baccarat: CardShoeEngine<BaccaratSettings, BaccaratTable> = baccaratEngine,
    dragonTiger: CardShoeEngine<DragonTigerSettings, DragonTigerTable> = dragonTigerEngine;
  const verify = (
    baccaratTable: BaccaratTable,
    dragonTigerTable: DragonTigerTable,
    context: CardShoeContext<BaccaratTable>,
    clock: CardShoeClockContext<DragonTigerTable>,
  ) => {
    baccarat.currentOdds(baccaratTable);
    dragonTiger.currentOdds(dragonTigerTable);
    // @ts-expect-error Baccarat's shared engine adapter cannot consume a Dragon Tiger result/configuration.
    baccarat.currentOdds(dragonTigerTable);
    // @ts-expect-error The reverse engine/table mismatch is also rejected.
    dragonTiger.prepareHand(io, baccaratTable);
    // @ts-expect-error Player contexts retain their selected concrete table.
    context.table = dragonTigerTable;
    // @ts-expect-error Timer contexts preserve the original game-specific prepared state.
    clock.table = baccaratTable;
    // @ts-expect-error Prepared baccarat cards retain their actual numeric card IDs.
    context.table.preparedHand!.player.push("ace");
    // @ts-expect-error A Dragon Tiger prepared hand does not expose baccarat player cards.
    clock.table.preparedHand!.player;
  };
  void verify;
});

test("typed baccarat shared entry passes its original resident table to preparation and price hooks without thawing the prepared hand", () => {
  const game: CardShoeGame<BaccaratTable, BaccaratSettings> = new BaccaratGame(),
    calls: { name: string; table: BaccaratTable }[] = [];
  const engine: CardShoeEngine<BaccaratSettings, BaccaratTable> = {
    ...baccaratEngine,
    prepareHand(io, table) {
      calls.push({ name: "prepare", table });
      return baccaratEngine.prepareHand(io, table);
    },
    currentOdds(table) {
      calls.push({ name: "prices", table });
      return baccaratEngine.currentOdds(table);
    },
  };
  game.engine = engine;
  const table = game.createTable(580000, 58, { play_mode: 0, robot_behavior: { enabled: false } }),
    deck = table.deck,
    bets = table.playerBets,
    session = { userId: 42, wallet: 1000 };
  const ctx: CardShoeContext<BaccaratTable> = { table, session, io, send() {} };
  game.beforeTick(ctx);
  const hand = table.preparedHand,
    prices = engine.currentOdds(table),
    config = table.config;
  assert.ok(hand);
  assert.equal(hand.areaOdds, prices);
  game.config = { ...game.config, odds: { 1: 999 }, sideOdds: {} };
  game.beforeTick(ctx);
  game.betOptions(table);
  game.buildConf(table);
  game.enterSnapshot(table, session);
  assert.equal(table.preparedHand, hand);
  assert.equal(engine.currentOdds(table), prices);
  assert.equal(table.config, config);
  assert.equal(table.deck, deck);
  assert.equal(table.playerBets, bets);
  assert.equal(session.wallet, 1000);
  assert.equal(calls.filter((call) => call.name === "prepare").length, 1);
  assert.ok(calls.every((call) => call.table === table));
});

test("typed dragon-tiger shared entry preserves its own frozen quote and shoe while retaining the native snapshot shape", (t) => {
  t.mock.method(Date, "now", () => 1800000000000);
  const game: CardShoeGame<DragonTigerTable, DragonTigerSettings> = new DragonTigerGame(),
    calls: DragonTigerTable[] = [];
  const engine: CardShoeEngine<DragonTigerSettings, DragonTigerTable> = {
    ...dragonTigerEngine,
    prepareHand(io, table) {
      calls.push(table);
      return dragonTigerEngine.prepareHand(io, table);
    },
    enterSnapshot(table, session) {
      calls.push(table);
      return dragonTigerEngine.enterSnapshot(table, session);
    },
  };
  game.engine = engine;
  const table = game.createTable(590000, 59, { play_mode: 0, robot_behavior: { enabled: false } }),
    deck = table.deck,
    bets = table.playerBets,
    session = { userId: 42, wallet: 1000 };
  const ctx: CardShoeClockContext<DragonTigerTable> = { table, io };
  game.beforeTick(ctx);
  const hand = table.preparedHand,
    prices = engine.currentOdds(table);
  assert.ok(hand);
  const frozen = hand.areaOdds,
    original = engine.enterSnapshot(table, session),
    snapshot = game.enterSnapshot(table, session);
  assert.deepEqual(snapshot, original);
  assert.equal(snapshot.roomType, 59);
  assert.equal(snapshot.points, 1000);
  game.config = { ...game.config, odds: { 1: 999 } };
  game.beforeTick(ctx);
  assert.equal(table.preparedHand, hand);
  assert.equal(hand.areaOdds, frozen);
  assert.deepEqual(engine.currentOdds(table), prices);
  assert.equal(table.deck, deck);
  assert.equal(table.playerBets, bets);
  assert.equal(session.wallet, 1000);
  assert.ok(calls.every((row) => row === table));
});
