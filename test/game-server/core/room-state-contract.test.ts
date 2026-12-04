import assert from "node:assert/strict";
import test from "node:test";
import type {
  RoomLifecycle,
  RoomPerson,
  RoomStatsTable,
} from "../../../game-server/src/core/room-types.ts";
import {
  initializeLifetime,
  prepareClosure,
  ROOM_LIFETIME_MS,
} from "../../../game-server/src/core/room-lifecycle.ts";
import {
  beginHandStats,
  finishHandStats,
  initializeRoomStats,
  ranking,
} from "../../../game-server/src/core/room-features.ts";

test("closure keeps the original refund ledger after adoption and repeated close requests", () => {
  const table: RoomLifecycle = {
    kind: "normal",
    roomType: 19,
    createdAt: 1000,
    phase: "idle",
    members: [
      { uid: 7, point: 100 },
      { uid: 7, point: 200 },
      { uid: 8, point: 50 },
      { uid: 9, point: 999, bot: true },
    ],
  };
  initializeLifetime(table, 2000);
  const closure = prepareClosure(table, 3000),
    payout = closure.payouts.get(7)!;
  assert.equal(payout.amount, 300);
  assert.equal(closure.payouts.size, 2);
  payout.credited = true;
  payout.persisted = true;
  // A subsequent module adopts the same resident state after seats are cleared.
  table.members = [];
  initializeLifetime(table, 4000);
  const repeated = prepareClosure(table, 5000);
  assert.equal(repeated, closure);
  assert.equal(repeated.payouts.get(7), payout);
  assert.equal(payout.credited, true);
  assert.equal(payout.persisted, true);
  assert.equal(closure.closedAt, 3000);
  assert.equal(table.expiresAt, 1000 + ROOM_LIFETIME_MS);
  assert.equal(table.closing, true);
});

test("settlement accounts for a removed participant once and retains the resident ranking", () => {
  const departed: RoomPerson = { uid: 7, point: 80, totalBet: 20, openingPoint: 100 };
  const remaining: RoomPerson = { uid: 8, point: 120, totalBet: 20, openingPoint: 100 };
  let starts = 0,
    finishes = 0,
    reports = 0;
  const table: RoomStatsTable = {
    kind: "normal",
    roomType: 987,
    currentInning: 1,
    createdAt: 1000,
    phase: "playing",
    members: [departed, remaining],
    hand: { pot: 40 },
    beginSeatFinance() {
      starts++;
    },
    finishSeatFinance() {
      finishes++;
    },
    recordUserCenter() {
      reports++;
    },
  };
  const stats = initializeRoomStats(table),
    players = stats.players;
  beginHandStats(table, [departed, remaining]);
  table.members = [remaining];
  finishHandStats(table, [{ uid: 8, score: 20, xiaZhuData: 20 }], { winner: 8 });
  finishHandStats(table, [{ uid: 8, score: 20, xiaZhuData: 20 }], { winner: 8 });
  initializeRoomStats(table);
  const report = ranking(table, 2000);
  assert.equal(table.roomFeatures, stats);
  assert.equal(stats.players, players);
  assert.deepEqual([starts, finishes, reports], [1, 1, 1]);
  assert.deepEqual([stats.totalHands, stats.totalStream, stats.totalPot], [1, 40, 40]);
  assert.equal(players.get(7)!.winLostScore, -20);
  assert.equal(players.get(7)!.totalHands, 1);
  assert.equal(report.userList.find((row) => row.uid === 7)!.onTableFlag, 0);
  assert.equal(report.userList.find((row) => row.uid === 8)!.winLostScore, 20);
  assert.equal(table.createdAt, 1000);
  assert.equal(table.expiresAt, 1000 + ROOM_LIFETIME_MS);
});
