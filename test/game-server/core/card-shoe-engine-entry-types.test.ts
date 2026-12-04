import test from "node:test";
import assert from "node:assert/strict";
import type { RoomState, PlayerSession } from "../../../shared/types.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";
import type { BaccaratTable, BaccaratSeed } from "../../../game-server/src/games/baccarat/types.ts";
import type { DragonTigerTable } from "../../../game-server/src/games/dragon-tiger/types.ts";
import * as baccarat from "../../../game-server/src/games/baccarat/engine.ts";
import * as dragonTiger from "../../../game-server/src/games/dragon-tiger/engine.ts";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame.ts";

const io: TableIO = { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} };

test("actual card-shoe engine exports reject foreign tables and unprepared legacy registry views", () => {
  const verify = (
    b: BaccaratTable,
    d: DragonTigerTable,
    seed: BaccaratSeed,
    legacy: RoomState,
    session: PlayerSession,
  ) => {
    baccarat.currentOdds(b);
    dragonTiger.prepareHand(io, d);
    baccarat.migrateTable(seed);
    // @ts-expect-error The actual baccarat engine must reject Dragon Tiger hand fields.
    baccarat.prepareHand(io, d);
    // @ts-expect-error The actual Dragon Tiger engine must reject baccarat hand fields.
    dragonTiger.currentOdds(b);
    // @ts-expect-error Legacy registry lookup alone does not prove a baccarat table.
    baccarat.applyCycle(io, legacy, 6);
    // @ts-expect-error Snapshot exports require their concrete configuration and result state.
    dragonTiger.enterSnapshot(legacy, session);
    // @ts-expect-error A seed has not yet acquired its resident session/visitor bindings.
    baccarat.enterSnapshot(seed, session);
    // @ts-expect-error Migration accepts baccarat seeds, not Dragon Tiger tables.
    baccarat.migrateTable(d);
    // @ts-expect-error The legacy standalone timer also keeps its concrete baccarat boundary.
    baccarat.tickBaccarat(io, d);
    // @ts-expect-error The native multi-room export keeps Dragon Tiger's result contract.
    dragonTiger.multiRoomSnapshot(b, session);
    // @ts-expect-error Baccarat join cannot accidentally expose another engine's configuration.
    baccarat.onBaccaratJoin(() => {}, d);
  };
  void verify;
});

test("standalone baccarat seed migration binds resident collections in place and preserves prepared prices on repeat", () => {
  const cfg = { play_mode: 3, room_index: 2, robot_behavior: { enabled: false } },
    seed = baccarat.createBaccaratTable(580001, 58, cfg);
  const original = seed,
    config = seed.config,
    deck = seed.deck,
    bets = seed.playerBets;
  assert.equal("playerSessions" in seed, false);
  assert.equal("visitors" in seed, false);
  baccarat.migrateTable(seed);
  // Only this reviewed initializer supplies the legacy standalone seed's missing resident fields.
  const table = seed as BaccaratTable,
    session = { userId: 42, wallet: 1000 };
  const sessions = table.playerSessions,
    visitors = table.visitors;
  sessions.set(42, session);
  visitors.add(42);
  const hand = baccarat.prepareHand(io, table),
    prices = hand.areaOdds;
  baccarat.migrateTable(table, { ...config, odds: { 1: 999 }, sideOdds: {} });
  assert.equal(table, original);
  assert.equal(table.cfg, cfg);
  assert.equal(table.config, config);
  assert.equal(table.playMode, 3);
  assert.equal(table.deck, deck);
  assert.equal(table.deckPos, 0);
  assert.equal(table.playerBets, bets);
  assert.equal(table.playerSessions, sessions);
  assert.equal(table.visitors, visitors);
  assert.equal(sessions.get(42), session);
  assert.ok(visitors.has(42));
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
  dragonTiger.migrateTable(table);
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
