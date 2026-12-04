import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import type {
  CardPayoutSession,
  CardPayoutTable,
  CardPayoutIO,
  CardPayoutAdapter,
  CardPayoutResult,
} from "../../../game-server/src/core/hundred-card-payout-types.ts";
import type { ResolvedWallet } from "../../../game-server/src/wallet/types.ts";
import { walletOf } from "../../../game-server/src/wallet/index.ts";
import { createRoundFinance } from "../../../game-server/src/wallet/round-finance.ts";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes.ts";

function fixture() {
  return historyFixture(
    ["hundred-card-payout", "hundred-finance"].map((name) =>
      fileURLToPath(new URL("../../../game-server/src/core/" + name + ".ts", import.meta.url)),
    ),
  );
}

test("typed shared payout retains earlier progress across a later rejection, pays disconnected players and isolates robots after replacement", async () => {
  const runtime = fixture();
  const human = { userId: 17, wallet: 900 },
    offline = { userId: 18, wallet: 900 },
    robot = { userId: 90000001, wallet: 900, bot: true };
  const sessions: CardPayoutSession[] = [human, offline, robot];
  const result: CardPayoutResult = { areas: [1] };
  const table: CardPayoutTable = {
    roomId: 700000,
    roomType: 58,
    inning: 1,
    lastResult: result,
    playerSessions: new Map(sessions.map((session) => [session.userId!, session])),
    playerBets: new Map(sessions.map((session) => [session.userId!, [{ areaId: 1, total: 100 }]])),
    visitors: new Set([17, robot.userId]),
  };
  const credits: number[] = [],
    saves: number[] = [],
    sent: number[] = [];
  let rejected = false,
    records = 0;
  const io: CardPayoutIO = {
    wallet: {
      credit(session: CardPayoutSession, amount: number) {
        credits.push(session.userId!);
        if (session === offline && !rejected) {
          rejected = true;
          return { ok: false };
        }
        session.wallet! += amount;
        return { ok: true };
      },
      persist(session: CardPayoutSession) {
        saves.push(session.userId!);
      },
    },
    forEachPlayer(visit) {
      visit(human);
    },
    sendUser(uid) {
      sent.push(uid);
    },
  };
  const adapter: CardPayoutAdapter<CardPayoutTable, CardPayoutResult> = {
    calculate(_table, _result, bets) {
      const stake = bets.reduce((sum, bet) => sum + bet.total, 0);
      return { payout: stake * 2, realScore: stake, areaWinningScores: { 1: stake } };
    },
    snapshot() {
      return {};
    },
    resultPayload() {
      return {};
    },
    record(_table, received, participants) {
      records++;
      assert.equal(received, result);
      assert.equal(participants.get(18), offline);
    },
    bankerAreas: [[1], [2]],
  };
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-card-payout.ts");
    await assert.rejects(old.settleCardBets(io, table, adapter)!, /payout rejected/);
    const settled = result.settlements,
      first = settled!.get(17),
      second = settled!.get(18);
    assert.equal(first?.credited, true);
    assert.equal(first?.persisted, true);
    assert.equal(first?.notified, true);
    assert.equal(second?.credited, undefined);
    assert.equal(result.settled, undefined);
    assert.equal(result.cardPayoutTask, undefined);
    assert.equal(table.playerSessions!.get(18), offline);
    assert.deepEqual(credits, [17, 18]);
    assert.deepEqual(sent, [17, 17, 17]);
    assert.equal(records, 0);
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    const task = next.settleCardBets(io, table, adapter)!;
    assert.equal(old.settleCardBets(io, table, adapter), task);
    await task;
    assert.equal(result.settlements, settled);
    assert.equal(settled!.get(17), first);
    assert.equal(settled!.get(18), second);
    assert.deepEqual(credits, [17, 18, 18]);
    assert.deepEqual(saves, [17, 18]);
    assert.deepEqual(sent, [17, 17, 17, 18, 18, 18]);
    assert.equal(table.playerSessions!.has(18), false);
    assert.equal(human.wallet, 1100);
    assert.equal(offline.wallet, 1100);
    assert.equal(robot.wallet, 1100);
    assert.equal(records, 1);
    assert.equal(result.settled, true);
    assert.equal(table.hundredSettledInning, 1);
    assert.equal(result.cardPayoutTask, undefined);
    await old.settleCardBets(io, table, adapter);
    assert.equal(records, 1);
    assert.deepEqual(credits, [17, 18, 18]);
  } finally {
    runtime.close();
  }
});

test("typed financial metadata preserves original round identity, wager keys and original controller choice across replacement", async () => {
  const runtime = fixture();
  const routes = createGameRouteIndex([
    {
      gameType: 1002,
      roomType: 58,
      number: 92058,
      symbol: "typed-baccarat",
      state: 1,
      isFrozen: 0,
    },
  ]);
  const controller = createRoundFinance(
    {
      async finance() {
        throw Error("metadata must not submit money");
      },
    },
    { routes },
  );
  const table = {
    agentId: 7,
    roomId: 700000,
    roomType: 58,
    inning: 3,
    cfg: { game_type: 1002, room_type: 58, finance_level: 1 },
  };
  const wagers = [
    { areaId: 1, total: 100 },
    { areaId: 2, total: 200 },
  ];
  const wallet: ResolvedWallet = walletOf({ wallet: { lottery: controller } });
  try {
    runtime.write(0);
    const old = (await runtime.load(
      1,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-finance.ts");
    const round = old.financeRound(table),
      metadata = old.wagerFinance(wallet, table, wagers, 2, "attempt-7");
    assert.equal(metadata?.finance?.round, round);
    assert.equal(metadata?.finance?.table, table);
    assert.deepEqual(metadata?.finance?.bets, [
      { areaId: "smart:attempt-7:1", amount: 200 },
      { areaId: "smart:attempt-7:2", amount: 400 },
    ]);
    const identity = controller.identity(table, round);
    runtime.write(1);
    const next = (await runtime.load(1, 1)) as typeof old;
    assert.equal(next.financeRound(table), round);
    assert.equal(next.creditFinance(wallet, table, "payout").finance?.round, round);
    assert.deepEqual(controller.identity(table, next.financeRound(table)), identity);
    const disabled = walletOf({
      wallet: {
        lottery: controller,
        lotteryFor() {
          return null;
        },
      },
    });
    assert.equal(next.usesLottery(disabled, table), false);
    assert.equal(next.wagerFinance(disabled, table, wagers), undefined);
    assert.deepEqual(next.creditFinance(disabled, table, "cancel"), {});
    assert.deepEqual(wagers, [
      { areaId: 1, total: 100 },
      { areaId: 2, total: 200 },
    ]);
    table.inning++;
    assert.notEqual(next.financeRound(table), round);
    assert.equal(round.inning, 3);
  } finally {
    runtime.close();
  }
});
