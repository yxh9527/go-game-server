import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";
import type { WalletSession } from "../../../game-server/src/wallet/types.ts";
import type { HundredBankerResult } from "../../../game-server/src/core/hundred-banker-types.ts";

function fixture() {
  return historyFixture(
    ["hundred-banker", "hundred-finance"].map((name) =>
      fileURLToPath(new URL("../../../game-server/src/core/" + name + ".ts", import.meta.url)),
    ),
  );
}
const groups = [
  [1, 2, 3, 9],
  [4, 5, 6, 7, 8],
];

test("typed banker retains its funding wait and dual-region responsibility across replacement without repeating debit", async () => {
  const runtime = fixture(),
    game = new BaccaratGame();
  const table = game.createTable(700000, 58, { play_mode: 0, robot_behavior: { enabled: false } });
  const session = { userId: 42, wallet: 100000 },
    debits: number[] = [];
  let release!: () => void,
    started!: () => void,
    saves = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    began = new Promise<void>((resolve) => {
      started = resolve;
    });
  const io: TableIO = {
    wallet: {
      debit(player: WalletSession, amount: number) {
        debits.push(amount);
        player.wallet! -= amount;
        return { ok: true };
      },
      async persist() {
        saves++;
        if (saves === 1) {
          started();
          await gate;
          throw Error("funding save unavailable");
        }
      },
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer(visit) {
      visit(session);
    },
  };
  const ctx = { table, session, io, send() {} };
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-banker.ts");
    old.request(ctx, 6133, { bankerType: 1, amount: 10000, maxWinLoseAmount: 10000 }, groups);
    old.request(ctx, 6133, { bankerType: 2, amount: 20000, maxWinLoseAmount: 20000 }, groups);
    const state = table.hundredBankers!,
      entries = state.entries,
      first = entries[0],
      second = entries[1];
    const task = old.boundary(ctx, groups)!;
    await began;
    const collateral = state.collaterals;
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    assert.equal(next.boundary(ctx, groups), task);
    assert.equal(state.task, task);
    assert.equal(state.entries, entries);
    assert.equal(entries[0], first);
    assert.equal(entries[1], second);
    release();
    await assert.rejects(task, /funding save unavailable/);
    assert.equal(first.dirty, true);
    assert.equal(state.task, null);
    await next.boundary(ctx, groups);
    assert.deepEqual(debits, [10000, 20000]);
    assert.equal(session.wallet, 70000);
    assert.equal(saves, 3);
    assert.equal(first.dirty, false);
    assert.equal(first.session, session);
    assert.equal(state.collaterals, collateral);
    table.totalBetsByArea.find((row) => row.areaId === 1)!.total = 100;
    table.totalBetsByArea.find((row) => row.areaId === 4)!.total = 100;
    const hand = game.engine.prepareHand(io, table);
    next.lock(table, hand, groups, game.engine.currentOdds(table));
    const allocations = hand.bankers;
    old.lock(table, hand, groups, game.engine.currentOdds(table));
    assert.equal(hand.bankers, allocations);
    assert.equal(allocations![0].entry, first);
    assert.equal(allocations![1].entry, second);
    const result: HundredBankerResult = {
      settlements: new Map([[99, { areaWinningScores: { 1: -100, 4: 100 } }]]),
    };
    next.settle(io, table, result, groups);
    old.settle(io, table, result, groups);
    assert.equal(first.amount, 10100);
    assert.equal(second.amount, 19900);
    assert.equal(first.totalBankerCount, 1);
    assert.equal(second.totalBankerCount, 1);
    assert.equal(result.bankerSettlements!.get(42)!.score, 0);
    assert.equal(result.bankerSettlements!.get(42)!.areas.length, 2);
    assert.equal(state.entries, entries);
    assert.equal(result.bankersSettled, true);
  } finally {
    release();
    runtime.close();
  }
});

test("typed banker preserves an already credited refund while reconnecting and retrying its save after replacement", async () => {
  const runtime = fixture(),
    game = new BaccaratGame();
  const table = game.createTable(700000, 58, { play_mode: 0, robot_behavior: { enabled: false } });
  const session = { userId: 42, wallet: 100000 },
    other = { userId: 43, wallet: 100000 };
  const credits: number[] = [];
  let holding = false,
    release!: () => void,
    started!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    began = new Promise<void>((resolve) => {
      started = resolve;
    });
  const saved: WalletSession[] = [];
  const io: TableIO = {
    wallet: {
      debit(player: WalletSession, amount: number) {
        player.wallet! -= amount;
        return { ok: true };
      },
      credit(player: WalletSession, amount: number) {
        credits.push(amount);
        player.wallet! += amount;
        return { ok: true };
      },
      async persist(player: WalletSession) {
        saved.push(player);
        if (holding) {
          started();
          await gate;
          throw Error("refund save unavailable");
        }
      },
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer() {},
  };
  const ctx = { table, session, io, send() {} };
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-banker.ts");
    old.request(ctx, 6133, { bankerType: 1, amount: 20000, maxWinLoseAmount: 20000 }, groups);
    old.request(
      { ...ctx, session: other },
      6133,
      { bankerType: 1, amount: 10000, maxWinLoseAmount: 10000 },
      groups,
    );
    await old.boundary(ctx, groups);
    const state = table.hundredBankers!,
      entries = state.entries,
      first = entries[0],
      second = entries[1];
    old.request(ctx, 6134, { bankerType: 1 }, groups);
    table.inning++;
    holding = true;
    const task = old.boundary(ctx, groups)!;
    await began;
    const refunds = state.refunds,
      refund = refunds[0];
    assert.equal(refund.credited, true);
    assert.equal(refund.e, first);
    assert.equal(session.wallet, 100000);
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    next.leave(table, session);
    const reconnected = { userId: 42, wallet: session.wallet };
    next.bind(table, reconnected);
    assert.equal(next.boundary(ctx, groups), task);
    assert.equal(first.session, reconnected);
    release();
    await assert.rejects(task, /refund save unavailable/);
    assert.equal(state.refunds, refunds);
    assert.equal(refunds[0], refund);
    assert.equal(state.task, null);
    holding = false;
    await next.boundary({ ...ctx, session: reconnected }, groups);
    assert.deepEqual(credits, [20000]);
    assert.equal(reconnected.wallet, 100000);
    assert.equal(saved.at(-1), reconnected);
    assert.equal(state.entries, entries);
    assert.deepEqual(entries, [second]);
    assert.equal(second.session, other);
    assert.equal(other.wallet, 90000);
    assert.equal(refunds.length, 0);
    assert.equal(state.preparedInning, table.inning);
    await old.boundary(ctx, groups);
    assert.deepEqual(credits, [20000]);
  } finally {
    release();
    runtime.close();
  }
});
