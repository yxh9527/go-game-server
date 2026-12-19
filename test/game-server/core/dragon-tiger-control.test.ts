import test from "node:test";
import assert from "node:assert/strict";
import config from "../../../game-server/src/games/dragon-tiger/config";
import { configuredOdds } from "../../../game-server/src/games/dragon-tiger/odds";
import { winningAreas } from "../../../game-server/src/games/dragon-tiger/rules";
import type {
  DragonTigerPrepared,
  DragonTigerTable,
} from "../../../game-server/src/games/dragon-tiger/types";
import { applyCycle, makeShoe, prepareHand } from "../../../game-server/src/games/dragon-tiger/engine";
import {
  applyDragonTigerDecision,
  buildDragonTigerCandidates,
  calculateDragonTigerPayment,
  hasHumanBets,
  humanLiability,
  selectDragonTigerControl,
  type DragonTigerControlPayload,
} from "../../../game-server/src/core/control/hundred/dragon-tiger-candidates";
import { commitShoeHand } from "../../../game-server/src/core/hundred/card-shoe/fair-proof";
import type { ControlDecision } from "../../../game-server/src/core/control/types";
import { PUSH } from "../../../game-server/src/messages";

function areaOdds(mode: unknown = 0) {
  return configuredOdds(config, mode);
}

function baseTable(overrides: Partial<DragonTigerTable> = {}): DragonTigerTable {
  const deck = makeShoe(1);
  const table = {
    roomId: 59001,
    roomType: 59,
    roomIndex: 1,
    gameId: "dragon-tiger",
    kind: "hundred" as const,
    agentId: 7,
    inning: 3,
    state: 3,
    playMode: 0,
    people: 1,
    tick: 0,
    deck,
    deckPos: 0,
    cutIndex: 50,
    totalCardsNum: deck.length,
    remainCardsNum: deck.length,
    collectCardCount: 0,
    dealCardCount: 0,
    dealRealCount: 0,
    supplyState: 0,
    totalBetsByArea: [],
    playerBets: new Map(),
    playerSessions: new Map(),
    ways: { 1: [], 9: [] },
    lastResult: null,
    preparedHand: null,
    config,
    cfg: {
      game_number: 91002,
      finance_level: 1,
      play_mode: 0,
      room_index: 1,
      game_room_config_id: 172,
    },
    ...overrides,
  };
  return table as DragonTigerTable;
}

function preparedFrom(
  table: DragonTigerTable,
  dragon: number,
  tiger: number,
): DragonTigerPrepared {
  const start = table.deckPos;
  table.deck[start] = dragon;
  table.deck[start + 1] = tiger;
  return {
    dragon,
    tiger,
    next: start + 2,
    areaOdds: areaOdds(table.playMode),
  };
}

test("dragon-tiger liability: win pays stake+net; tie half-refunds main dragon/tiger bets", () => {
  const table = baseTable();
  const odds = areaOdds();
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerSessions!.set(72, { userId: 72, bot: true, currency: "CNY" });
  table.playerBets.set(71, [
    { areaId: 1, total: 10000 },
    { areaId: 2, total: 5000 },
  ]);
  table.playerBets.set(72, [{ areaId: 1, total: 99999 }]);

  // Dragon A(0)=1, Tiger 2=3 → tiger wins (area 2). Bot wager ignored.
  const dragon = 0;
  const tiger = 2;
  assert.deepEqual(winningAreas(dragon, tiger).areas[0], 2);
  const tigerWin = humanLiability(table, dragon, tiger, odds);
  assert.equal(tigerWin.betScore, 15000);
  const payment = calculateDragonTigerPayment(
    table,
    { areas: winningAreas(dragon, tiger).areas, areaOdds: odds },
    table.playerBets.get(71)!,
  );
  // area1 lose -10000; area2 win +5000 (odds 1.0) → realScore -5000; payout 10000
  assert.equal(payment.realScore, -10000 + 5000);
  assert.equal(payment.payout, 10000);
  assert.equal(tigerWin.payoutScore, 10000);

  // Tie: same point (0 and 13 both point 1); areas include 3; main 1/2 half-refund.
  const tieDragon = 0;
  const tieTiger = 13;
  assert.equal(winningAreas(tieDragon, tieTiger).areas[0], 3);
  const tie = humanLiability(table, tieDragon, tieTiger, odds);
  assert.equal(tie.betScore, 15000);
  // half of 10000 + half of 5000 = 7500
  assert.equal(tie.payoutScore, 7500);
  const tiePayment = calculateDragonTigerPayment(
    table,
    {
      areas: winningAreas(tieDragon, tieTiger).areas,
      areaOdds: odds,
    },
    table.playerBets.get(71)!,
  );
  assert.equal(tiePayment.realScore, -5000 + -2500);
  assert.equal(tiePayment.payout, 7500);
});

test("mode3 sampling keeps the publicly exposed dragon card fixed", () => {
  const table = baseTable({ playMode: 3 });
  const natural = preparedFrom(table, 12, 25);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 1000 }]);

  let calls = 0;
  const rng = () => {
    calls += 1;
    return 0.42;
  };
  const candidates = buildDragonTigerCandidates(table, natural, undefined, {
    sampleCount: 24,
    rng,
  });
  assert.ok(calls > 0);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose,win");
  const remaining = table.deck.slice(natural.next - 2);
  const remainingKey = [...remaining].sort((a, b) => a - b);
  for (const candidate of candidates) {
    const payload = candidate.payload as DragonTigerControlPayload;
    assert.equal(payload.dragon, 12);
    assert.deepEqual(
      [...payload.workTail].sort((a, b) => a - b),
      remainingKey,
    );
  }
});

test("mode3 sampling never duplicates the fixed dragon card in workTail", () => {
  const table = baseTable({ playMode: 3 });
  const natural = preparedFrom(table, 12, 25);
  const start = natural.next - 2;
  table.deck[start + 2] = 12;
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 1000 }]);

  const remaining = table.deck.slice(start);
  const remainingKey = [...remaining].sort((a, b) => a - b);
  const candidates = buildDragonTigerCandidates(table, natural, undefined, {
    sampleCount: 48,
    rng: () => 0.17,
  });
  for (const candidate of candidates) {
    const payload = candidate.payload as DragonTigerControlPayload;
    assert.equal(payload.workTail[0], 12);
    assert.deepEqual(
      [...payload.workTail].sort((a, b) => a - b),
      remainingKey,
    );
  }
});

test("finance selecting lose applies lose payload locally without committing fair proof", () => {
  const table = baseTable();
  const natural = preparedFrom(table, 0, 1);
  const bankers = [
    {
      entry: {
        uid: 80,
        name: "banker",
        icon: "",
        session: { userId: 80, bot: false, currency: "CNY" },
        bankerType: 1 as const,
        amount: 1_000_000,
        maxWinLoseAmount: 1_000_000,
        bankerCount: 10,
        totalBankerCount: 0,
        totalWinLoseAmount: 0,
        onBanker: true,
        order: 1,
      },
      cap: 1_000_000,
      denominator: 1_000_000,
      bankerType: 1,
    },
  ];
  natural.bankers = bankers;
  natural.bankerExposure = [400_000, 0];
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const start = natural.next - 2;
  const losePayload: DragonTigerControlPayload = {
    dragon: 4,
    tiger: 5,
    start,
    workTail: [4, 5, ...table.deck.slice(start + 2)],
    areaOdds: natural.areaOdds,
  };
  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: "0.00",
    decisionId: "d-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: {
      id: "lose",
      mode: "PLAYER_LOSE",
      betAmount: "100.00",
      payout: "0.00",
      payload: losePayload,
    },
  };
  const io = {
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer() {},
    writeFairProof() {},
  };

  const applied = applyDragonTigerDecision(io as never, table, natural, decision);
  assert.equal(applied.dragon, 4);
  assert.equal(applied.tiger, 5);
  assert.equal(table.preparedHand, applied);
  assert.deepEqual(table.deck.slice(start, start + 2), [4, 5]);
  assert.equal(applied.bankers, bankers);
  assert.deepEqual(applied.bankerExposure, [400_000, 0]);
  assert.notEqual(applied.bankerExposure, natural.bankerExposure);
  assert.equal(table.fairCodes?.get(table.inning), undefined);

  commitShoeHand(io as never, table, table.deck, start, ["dragon", "tiger"]);
  const proof = table.fairCodes?.get(table.inning);
  assert.ok(proof);
  assert.equal(JSON.parse(proof!.pokerList[start].pokerInfo).index, 4);
  assert.equal(JSON.parse(proof!.pokerList[start + 1].pokerInfo).index, 5);
});

test("natural revert restores preparedHand and shoe workTail", () => {
  const table = baseTable();
  const natural = preparedFrom(table, 0, 1);
  const start = natural.next - 2;
  const naturalTail = table.deck.slice(start);
  table.preparedHand = natural;
  const io = { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {}, writeFairProof() {} };
  applyDragonTigerDecision(io as never, table, natural, {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: "0",
    decisionId: "d-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: {
      id: "lose",
      mode: "PLAYER_LOSE",
      betAmount: "0",
      payout: "0",
      payload: {
        dragon: 4,
        tiger: 5,
        start,
        workTail: [4, 5, ...table.deck.slice(start + 2)],
        areaOdds: natural.areaOdds,
      },
    },
  });
  assert.equal(table.preparedHand!.dragon, 4);
  const restored = applyDragonTigerDecision(io as never, table, natural, {
    selectedCandidateId: "natural",
    mode: "NATURAL",
    maxPayout: "0",
    decisionId: "reset",
    reason: "NATURAL",
    candidate: { id: "natural", mode: "NATURAL", betAmount: "0", payout: "0" },
  });
  assert.equal(restored.dragon, 0);
  assert.equal(restored.tiger, 1);
  assert.deepEqual(table.deck.slice(start), naturalTail);
  assert.equal(table.preparedHand, restored);
});

test("applyCycle commits fair proof once after PrePay (natural kept)", async () => {
  const table = baseTable();
  const natural = preparedFrom(table, 0, 1);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  let writes = 0;
  const io = {
    env: "prod",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91002, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            throw new Error("selectDragonTigerControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery() {},
      reserveLottery() {},
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 71, bot: false });
    },
    writeFairProof() {
      writes += 1;
    },
  };

  assert.equal(table.fairCodes?.get(table.inning), undefined);
  await applyCycle(io as never, table, 4);
  assert.equal(writes, 1);
  assert.ok(table.lastResult);
  const start = natural.next - 2;
  const proof = table.fairCodes?.get(table.inning);
  assert.ok(proof);
  assert.equal(JSON.parse(proof!.pokerList[start].pokerInfo).index, natural.dragon);
  assert.equal(JSON.parse(proof!.pokerList[start + 1].pokerInfo).index, natural.tiger);
  assert.deepEqual(table.lastResult.showdownPokers.dragon, [natural.dragon]);
  assert.deepEqual(table.lastResult.showdownPokers.tiger, [natural.tiger]);
});

test("selectDragonTigerControl asks finance and returns the selected lose candidate payload", async () => {
  const table = baseTable();
  const natural = preparedFrom(table, 0, 1);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  let sawCandidates = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91002, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision(request: {
            preferredMode?: string;
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            sawCandidates = request.candidates.length;
            assert.equal(request.preferredMode, "NATURAL");
            assert.ok(request.candidates.some((c) => c.id === "natural"));
            assert.ok(request.candidates.some((c) => c.id === "lose"));
            const lose = request.candidates.find((c) => c.id === "lose")!;
            return {
              code: 0,
              mode: lose.mode,
              selectedCandidateId: lose.id,
              maxPayout: lose.payout,
              decisionId: "decision-lose",
              reason: "POOL_TIGHT_FALLBACK_LOSE",
            };
          },
        };
      },
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer() {},
  };

  const decision = await selectDragonTigerControl(io as never, table, natural, {
    sampleCount: 16,
    rng: () => 0.3,
  });
  assert.ok(decision);
  assert.equal(decision!.selectedCandidateId, "lose");
  assert.equal(decision!.mode, "PLAYER_LOSE");
  assert.ok(sawCandidates >= 2);
  const applied = applyDragonTigerDecision(
    { ...io, writeFairProof() {}, forEachPlayer() {} } as never,
    table,
    natural,
    decision!,
  );
  const payload = decision!.candidate.payload as DragonTigerControlPayload;
  assert.equal(applied.dragon, payload.dragon);
  assert.equal(applied.tiger, payload.tiger);
});

test("no human bets: applyCycle stays sync, skips control, keeps natural result", async () => {
  const table = baseTable();
  table.playerSessions!.set(72, { userId: 72, bot: true, currency: "CNY" });
  table.playerBets.set(72, [{ areaId: 1, total: 5000 }]);
  assert.equal(hasHumanBets(table), false);

  let financeCalls = 0;
  const messages: number[] = [];
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-test", gameId: 91002, agent: 7, level: 1, symbol: "x" };
          },
          getPoolControlDecision() {
            financeCalls += 1;
            return { code: 0 };
          },
        };
      },
      reserveLottery() {},
    },
    broadcast(id: number) {
      messages.push(id);
    },
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 72, bot: true });
    },
    writeFairProof() {},
  };
  prepareHand(io as never, table);
  const natural = table.preparedHand!;
  const result = applyCycle(io as never, table, 4);
  assert.equal(result, undefined);
  assert.ok(table.lastResult);
  assert.equal(table.lastResult.d, winningAreas(natural.dragon, natural.tiger).d);
  assert.equal(table.lastResult.t, winningAreas(natural.dragon, natural.tiger).t);
  assert.deepEqual(table.lastResult.showdownPokers.dragon, [natural.dragon]);
  assert.deepEqual(table.lastResult.showdownPokers.tiger, [natural.tiger]);
  assert.ok(messages.includes(PUSH.SHOWDOWN_POKERS));
  assert.equal(financeCalls, 0);
});

test("applyCycle with human bets awaits prepay before SHOWDOWN_POKERS", async () => {
  const table = baseTable();
  const natural = preparedFrom(table, 0, 1);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const order: string[] = [];
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91002, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectDragonTigerControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery() {
        order.push("prepay");
      },
      reserveLottery() {
        order.push("reserve");
      },
    },
    broadcast(id: number) {
      if (id === PUSH.SHOWDOWN_POKERS) order.push("broadcast");
    },
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 71, bot: false });
    },
    writeFairProof() {},
  };

  const task = applyCycle(io as never, table, 4);
  assert.equal(typeof (task as Promise<unknown>)?.then, "function");
  await task;
  assert.deepEqual(order, ["prepay", "broadcast"]);
  assert.ok(table.lastResult);
  assert.equal(table.lastResult.showdownPokers.dragon[0], natural.dragon);
  assert.equal(table.lastResult.showdownPokers.tiger[0], natural.tiger);
});
