import assert from "node:assert/strict";
import test from "node:test";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame";
import type { TableIO } from "../../../game-server/src/core/game-types";
import * as engineModule from "../../../game-server/src/games/baccarat/engine";

test("Baccarat retains its frozen hand and coalesces a pending payout", async () => {
  let release!: () => void,
    started!: () => void,
    credits = 0,
    saves = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const session = { userId: 42, wallet: 9900 };
  const io: TableIO = {
    wallet: {
      async credit(player: { wallet: number }, amount: number) {
        credits++;
        started();
        await gate;
        player.wallet += amount;
        return { ok: true };
      },
      async persist() {
        saves++;
      },
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer(visit) {
      visit(session);
    },
  };
  try {
    const old = (engineModule) as typeof import("../../../game-server/src/games/baccarat/engine");
    const table = new BaccaratGame().createTable(700000, 58, {
      play_mode: 0,
      robot_behavior: { enabled: false },
    });
    table.playerSessions.set(42, session);
    table.visitors.add(42);
    table.deck = [3, 4, 26, 39, ...Array<number>(50).fill(9)];
    table.remainCardsNum = 54;
    table.playerBets.set(42, [{ areaId: 1, total: 100 }]);
    table.totalBetsByArea[0].total = 100;
    const hand = old.prepareHand(io, table),
      prices = hand.areaOdds,
      deck = table.deck,
      bets = table.playerBets;
    old.applyCycle(io, table, 3);
    old.applyCycle(io, table, 4);
    const result = table.lastResult;
    assert.ok(result);
    assert.ok(result.areas.includes(1));
    const first = old.applyCycle(io, table, 6);
    assert.ok(first);
    await began;
    const next = engineModule;
    table.config = { ...table.config, odds: { 1: 9 }, sideOdds: {} };
    assert.equal(next.prepareHand(io, table), hand);
    assert.equal(next.currentOdds(table), prices);
    assert.equal(next.applyCycle(io, table, 6), first);
    assert.equal(table.deck, deck);
    assert.equal(table.playerBets, bets);
    assert.equal(table.lastResult, result);
    assert.equal(credits, 1);
    assert.equal(session.wallet, 9900);
    release();
    await first;
    assert.equal(session.wallet, 10100);
    assert.equal(credits, 1);
    assert.equal(saves, 1);
    assert.equal(result.settled, true);
    assert.equal(result.settlementTask, null);
    assert.equal(result.settlements?.get(42)?.credited, true);
    await next.applyCycle(io, table, 6);
    assert.equal(credits, 1);
    assert.equal(saves, 1);
    assert.equal(table.preparedHand, hand);
    assert.equal(table.playerBets, bets);
  } finally {
    release();
  }
});
