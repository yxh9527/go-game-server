import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { BairenGame } from "../../../game-server/src/core/BairenGame.ts";
import type {
  BairenAdapter,
  BairenEngineIO,
  BairenEngineTable,
} from "../../../game-server/src/core/bairen-engine-types.ts";
import type { BairenSession } from "../../../game-server/src/core/bairen-entry-types.ts";
import type { WalletMetadata } from "../../../game-server/src/wallet/types.ts";
import config, { roomRules } from "../../../game-server/src/games/hundred-holdem/config.ts";
import adapter from "../../../game-server/src/games/hundred-holdem/hand.ts";

const reviewedAdapter: BairenAdapter = adapter;
function fixture() {
  return historyFixture([
    fileURLToPath(new URL("../../../game-server/src/core/bairen-engine.ts", import.meta.url)),
  ]);
}

test("typed shared engine retains the original cancellation responsibility across replacement and retries after deadline without a second wager", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const hot = fixture(),
    session = { userId: 42, agentId: 7, wallet: 10000 };
  let release!: () => void,
    started!: () => void,
    attempts = 0,
    debits = 0,
    credits = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    began = new Promise<void>((resolve) => {
      started = resolve;
    });
  const operations: unknown[] = [];
  const io: BairenEngineIO = {
    wallet: {
      debit(player: BairenSession, amount: number) {
        debits++;
        player.wallet! -= amount;
        return { ok: true };
      },
      async credit(player: BairenSession, amount: number, meta: WalletMetadata) {
        attempts++;
        operations.push(meta.operation);
        if (attempts === 1) {
          started();
          await gate;
          throw Error("cancel response unavailable");
        }
        credits++;
        player.wallet! += amount;
        return { ok: true };
      },
    },
    broadcast() {},
    sendUser() {},
    forEachPlayer(visit) {
      visit(session);
    },
  };
  try {
    hot.write(0);
    const old = (await hot.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/bairen-engine.ts");
    const engine = old.createBairenEngine(reviewedAdapter),
      game = new BairenGame({ ...config, kind: "hundred" }, engine, roomRules);
    const table = game.createTable(700000, 50, { play_mode: 1 }) as BairenEngineTable;
    table.playerSessions.set(42, session);
    table.visitors.add(42);
    engine.beginRound(io, table, now);
    table.state = 2;
    table.phaseEndsAt = now + 10000;
    const ctx = { table, session, io };
    assert.equal(
      engine.acceptBet(ctx, { roomType: 50, params: [{ areaId: 1, total: 100 }] }),
      true,
    );
    const hand = table.hand!,
      bets = table.playerBets,
      totals = table.totalBetsByArea;
    const request = engine.cancelBets(ctx, { roomType: 50, roomId: table.roomId, areaIds: [1] });
    await began;
    const operation = hand.pendingCancel,
      task = hand.cancelTask;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      replacement = next.createBairenEngine(reviewedAdapter);
    assert.equal(replacement.tick(io, table, now + 20000), undefined);
    assert.equal(hand.cancelTask, task);
    assert.equal(hand.pendingCancel, operation);
    assert.equal(table.hand, hand);
    assert.equal(table.playerBets, bets);
    assert.equal(table.totalBetsByArea, totals);
    assert.equal(
      engine.acceptBet(ctx, { roomType: 50, params: [{ areaId: 1, total: 100 }] }),
      false,
    );
    release();
    await assert.rejects(request, /cancel response unavailable/);
    assert.equal(hand.cancelTask, null);
    assert.equal(hand.pendingCancel, operation);
    now += 20000;
    await replacement.tick(io, table, now);
    assert.equal(hand.pendingCancel, undefined);
    assert.equal(hand.cancelTask, null);
    assert.equal(operations[0], operation);
    assert.equal(operations[1], operation);
    assert.equal(debits, 1);
    assert.equal(credits, 1);
    assert.equal(session.wallet, 10000);
    assert.deepEqual(bets.get(42), []);
    assert.equal(totals[1], 0);
    assert.equal(table.hand, hand);
  } finally {
    release();
    hot.close();
  }
});

test("typed shared settlement preserves completed players and roads across replacement after a later payout rejection", async () => {
  const hot = fixture(),
    first = { userId: 42, agentId: 7, wallet: 9900 },
    second = { userId: 43, agentId: 7, wallet: 9900 };
  const credits: number[] = [];
  let reject = true;
  const io: BairenEngineIO = {
    wallet: {
      credit(player: BairenSession, amount: number) {
        credits.push(player.userId);
        if (player === second && reject) return { ok: false };
        player.wallet! += amount;
        return { ok: true };
      },
    },
    broadcast() {},
    sendUser() {},
    forEachPlayer(visit) {
      visit(first);
      visit(second);
    },
  };
  try {
    hot.write(0);
    const old = (await hot.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/bairen-engine.ts");
    let roadUpdates = 0;
    const tracked: BairenAdapter = {
      ...reviewedAdapter,
      updateRoads(table, hand) {
        roadUpdates++;
        reviewedAdapter.updateRoads(table, hand);
      },
    };
    const engine = old.createBairenEngine(tracked),
      game = new BairenGame({ ...config, kind: "hundred" }, engine, roomRules);
    const table = game.createTable(700000, 50, { play_mode: 1 }) as BairenEngineTable;
    engine.beginRound(io, table);
    Object.assign(table.hand!, {
      winningAreas: [1],
      tieAreas: [],
      areaOdds: { 1: 1 },
      winner: "player",
    });
    table.playerSessions.set(42, first);
    table.playerSessions.set(43, second);
    table.visitors.add(42);
    table.visitors.add(43);
    table.playerBets.set(42, [{ areaId: 1, total: 100 }]);
    table.playerBets.set(43, [{ areaId: 1, total: 100 }]);
    const hand = table.hand!,
      bets = table.playerBets;
    await assert.rejects(engine.settleRound({ table, io }), /credit rejected/);
    const settlements = hand.settlements,
      receipt = settlements!.get(42),
      ways = table.ways;
    assert.equal(hand.settling, false);
    assert.equal(hand.settled, undefined);
    assert.equal(roadUpdates, 1);
    assert.deepEqual(credits, [42, 43]);
    assert.equal(first.wallet, 10100);
    assert.equal(second.wallet, 9900);
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      replacement = next.createBairenEngine(tracked);
    reject = false;
    await replacement.settleRound({ table, io });
    assert.equal(hand.settlements, settlements);
    assert.equal(settlements!.get(42), receipt);
    assert.equal(table.hand, hand);
    assert.equal(table.playerBets, bets);
    assert.equal(table.ways, ways);
    assert.equal(roadUpdates, 1);
    assert.deepEqual(credits, [42, 43, 43]);
    assert.equal(second.wallet, 10100);
    assert.equal(hand.settled, true);
    assert.equal(hand.settling, false);
    assert.equal(table.hundredSettledInning, 1);
    assert.equal(await engine.settleRound({ table, io }), false);
    assert.deepEqual(credits, [42, 43, 43]);
  } finally {
    hot.close();
  }
});
