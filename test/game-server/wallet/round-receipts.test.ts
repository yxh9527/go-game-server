import type { PlayerSession, RoomState } from "../../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { walletOperation } from "../../../game-server/src/wallet/operations";
import { createBairenEngine } from "../../../game-server/src/core/hundred/bairen/engine";
import { fixedOddsNet } from "../../../game-server/src/core/wager";

test("hundred payouts keep duplicate protection on the existing hand instead of permanent string-key receipts", async () => {
  const owner = {},
    session: PlayerSession = { userId: 42, agentId: 7, wallet: 1000 },
    credits = [];
  const engine = createBairenEngine({
    areaIds: [1],
    createHand: () => ({ winningAreas: [1], tieAreas: [] }),
    outcome: () => ({ winningAreas: [1], tieAreas: [], lostAreas: [] }),
    betNet: fixedOddsNet,
    resultCards: () => ({}),
    showdownTypes: () => ({}),
    updateRoads() {},
    roadSnapshot: () => [],
    visibleCards: () => ({}),
    visibleShowdown: () => ({}),
    emptyCards: () => ({}),
  });
  const table: RoomState = {
    agentId: 7,
    roomId: 500000,
    roomType: 50,
    inning: 1,
    config: {},
    rules: { betAreaOdds: { 1: 1 } },
    playerSessions: new Map<any, any>([[42, session]]),
    playerBets: new Map<any, any>([[42, [{ areaId: 1, total: 100 }]]]),
    visitors: new Set<any>([42]),
    hand: { winningAreas: [1], tieAreas: [] },
  } as any;
  const ctx = {
    table,
    io: { broadcast() {}, sendUser() {}, forEachPlayer() {} },
    runtime: {
      wallet: {
        credit(s, amount, meta) {
          credits.push(meta);
          return walletOperation(owner, s, amount, "credit", meta, () => {
            s.wallet += amount;
            return { ok: true };
          });
        },
      },
    },
  };
  await engine.settleRound(ctx);
  await engine.settleRound(ctx);
  assert.equal(credits.length, 1);
  assert.equal(session.wallet, 1200);
  assert.equal(credits[0].operation, table.hand);
  assert.equal(
    owner[Symbol.for("gogame.wallet.operations")].keys.size,
    0,
    "settling each hand must not grow the global receipt key map",
  );
});
