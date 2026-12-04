import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import type { BaccaratTable } from "../../../game-server/src/games/baccarat/types.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";

test("typed baccarat engines retain a frozen hand and the original pending payout across hot replacement", async () => {
  const runtime = historyFixture(
    ["engine", "rules", "odds", "config"].map((name) =>
      fileURLToPath(
        new URL("../../../game-server/src/games/baccarat/" + name + ".ts", import.meta.url),
      ),
    ),
  );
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
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/games/baccarat/engine.ts");
    const seed = old.createBaccaratTable(700000, 58, {
      play_mode: 0,
      robot_behavior: { enabled: false },
    });
    old.migrateTable(seed);
    // The standalone seed acquires its original sessions/visitors in migrate.
    const table = seed as BaccaratTable;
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
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    next.migrateTable(table, { ...table.config, odds: { 1: 9 }, sideOdds: {} });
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
    runtime.close();
  }
});
