import test from "node:test";
import assert from "node:assert/strict";
import type { RoomState, PlayerSession } from "../../../shared/types";
import type { TableIO } from "../../../game-server/src/core/game-types";
import type { BaccaratTable } from "../../../game-server/src/games/baccarat/types";
import type { DragonTigerTable } from "../../../game-server/src/games/dragon-tiger/types";
import * as baccarat from "../../../game-server/src/games/baccarat/engine";
import * as dragonTiger from "../../../game-server/src/games/dragon-tiger/engine";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame";

const io: TableIO = { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} };

test("actual card-shoe engine exports reject foreign tables and unprepared legacy registry views", () => {
  const verify = (
    b: BaccaratTable,
    d: DragonTigerTable,
    legacy: RoomState,
    session: PlayerSession,
  ) => {
    baccarat.currentOdds(b);
    dragonTiger.prepareHand(io, d);
    // @ts-expect-error The actual baccarat engine must reject Dragon Tiger hand fields.
    baccarat.prepareHand(io, d);
    // @ts-expect-error The actual Dragon Tiger engine must reject baccarat hand fields.
    dragonTiger.currentOdds(b);
    // @ts-expect-error Legacy registry lookup alone does not prove a baccarat table.
    baccarat.applyCycle(io, legacy, 6);
    // @ts-expect-error Snapshot exports require their concrete configuration and result state.
    dragonTiger.enterSnapshot(legacy, session);
    // @ts-expect-error The legacy standalone timer also keeps its concrete baccarat boundary.
    baccarat.tickBaccarat(io, d);
    // @ts-expect-error The native multi-room export keeps Dragon Tiger's result contract.
    dragonTiger.multiRoomSnapshot(b, session);
    // @ts-expect-error Baccarat join cannot accidentally expose another engine's configuration.
    baccarat.onBaccaratJoin(() => {}, d);
  };
  void verify;
});

test("Baccarat shoe prices stay frozen if policy changes during a bright hand", () => {
  const cfg = { play_mode: 3, room_index: 2, robot_behavior: { enabled: false } },
    table = new BaccaratGame().createTable(580001, 58, cfg),
    session = { userId: 42, wallet: 1000 };
  const sessions = table.playerSessions,
    visitors = table.visitors;
  sessions.set(42, session);
  visitors.add(42);
  const hand = baccarat.prepareHand(io, table),
    prices = hand.areaOdds;
  table.config = { ...table.config, odds: { 1: 999 }, sideOdds: {} };
  assert.equal(baccarat.prepareHand(io, table), hand);
  assert.equal(baccarat.currentOdds(table), prices);
  assert.deepEqual(baccarat.publicState(table).otherShowPoker, [hand.player[0]]);
  assert.equal(session.wallet, 1000);
});

test("direct Dragon Tiger native and multi-room exports share the original hand and expose their distinct result shapes", (t) => {
  t.mock.method(Date, "now", () => 1800000000000);
  const table = new DragonTigerGame().createTable(590001, 59, {
      play_mode: 0,
      robot_behavior: { enabled: false },
    }),
    session = { userId: 42, wallet: 1000 };
  table.deck = [12, 0, ...Array.from({ length: 50 }, (_, i) => i + 1)];
  table.remainCardsNum = 52;
  const hand = dragonTiger.prepareHand(io, table),
    prices = hand.areaOdds,
    deck = table.deck;
  dragonTiger.applyCycle(io, table, 4);
  const result = table.lastResult;
  assert.ok(result);
  const native = dragonTiger.enterSnapshot(table, session),
    multi = dragonTiger.multiRoomSnapshot(table, session);
  assert.deepEqual(native.showdownPoints, { dragon: [result.d], tiger: [result.t] });
  assert.equal("showdownPoints" in multi, false);
  assert.deepEqual(multi.showdownTypes, native.showdownTypes);
  table.config = { ...table.config, odds: { 1: 999, 2: 999, 3: 999 } };
  assert.equal(dragonTiger.prepareHand(io, table), hand);
  assert.equal(table.lastResult, result);
  assert.equal(result.areaOdds, prices);
  assert.equal(table.deck, deck);
  assert.equal(table.deckPos, 2);
  assert.deepEqual(
    dragonTiger.currentOdds(table),
    Object.fromEntries(
      Object.entries(prices).map(([id, row]) => [id, { ...row, odds: row.oddsList[0] / 100 }]),
    ),
  );
  assert.equal(session.wallet, 1000);
});
