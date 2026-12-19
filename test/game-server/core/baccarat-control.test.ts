import test from "node:test";
import assert from "node:assert/strict";
import config from "../../../game-server/src/games/baccarat/config";
import { configuredOdds } from "../../../game-server/src/games/baccarat/odds";
import { winningAreas } from "../../../game-server/src/games/baccarat/rules";
import type { BaccaratPrepared, BaccaratTable } from "../../../game-server/src/games/baccarat/types";
import { applyCycle, makeShoe, prepareHand } from "../../../game-server/src/games/baccarat/engine";
import {
  applyBaccaratDecision,
  buildBaccaratCandidates,
  calculateBaccaratPayment,
  hasHumanBets,
  humanLiability,
  selectBaccaratControl,
  type BaccaratControlPayload,
} from "../../../game-server/src/core/control/hundred/index";
import { commitShoeHand } from "../../../game-server/src/core/hundred/card-shoe/fair-proof";
import { beginFairHand } from "../../../game-server/src/core/fair/fair-code";
import type { ControlDecision } from "../../../game-server/src/core/control/types";
import { PUSH } from "../../../game-server/src/messages";

function areaOdds() {
  return configuredOdds(config);
}

function baseTable(overrides: Partial<BaccaratTable> = {}): BaccaratTable {
  const deck = makeShoe(1);
  const table = {
    roomId: 58001,
    roomType: 58,
    roomIndex: 1,
    gameId: "baccarat",
    kind: "hundred" as const,
    agentId: 7,
    inning: 3,
    state: 3,
    playMode: 0,
    people: 1,
    tick: 0,
    deck,
    deckPos: 0,
    cutIndex: 40,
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
      game_number: 91001,
      finance_level: 1,
      play_mode: 0,
      room_index: 1,
      game_room_config_id: 5803,
    },
    ...overrides,
  };
  return table as BaccaratTable;
}

function preparedFrom(
  table: BaccaratTable,
  player: number[],
  banker: number[],
): BaccaratPrepared {
  const start = table.deckPos;
  const cards = [...player, ...banker];
  for (let i = 0; i < cards.length; i += 1) table.deck[start + i] = cards[i];
  return {
    player: player.slice(),
    banker: banker.slice(),
    start,
    next: start + cards.length,
    areaOdds: areaOdds(),
  };
}

test("baccarat liability: banker win pays stake+net; tie refunds player/banker main bets to net 0", () => {
  const table = baseTable();
  const odds = areaOdds();
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerSessions!.set(72, { userId: 72, bot: true, currency: "CNY" });
  table.playerBets.set(71, [
    { areaId: 1, total: 10000 },
    { areaId: 2, total: 5000 },
  ]);
  table.playerBets.set(72, [{ areaId: 1, total: 99999 }]);

  // Player 3, banker 7 → banker wins (area 2). Bot wager is ignored.
  const player = [0, 1];
  const banker = [2, 3];
  assert.deepEqual(winningAreas(player, banker).areas[0], 2);
  const bankerWin = humanLiability(table, player, banker, odds);
  assert.equal(bankerWin.betScore, 15000);
  const payment = calculateBaccaratPayment(
    table,
    { player, banker, areas: winningAreas(player, banker).areas, areaOdds: odds },
    table.playerBets.get(71)!,
  );
  assert.equal(payment.realScore, -10000 + 4750);
  assert.equal(payment.payout, 9750);
  assert.equal(bankerWin.payoutScore, 9750);

  // Tie: areas include 3; main bets 1/2 net 0 → payout returns full stake.
  const tiePlayer = [0, 8];
  const tieBanker = [1, 7];
  assert.equal(winningAreas(tiePlayer, tieBanker).areas[0], 3);
  const tie = humanLiability(table, tiePlayer, tieBanker, odds);
  assert.equal(tie.betScore, 15000);
  assert.equal(tie.payoutScore, 15000);
  const tiePayment = calculateBaccaratPayment(
    table,
    {
      player: tiePlayer,
      banker: tieBanker,
      areas: winningAreas(tiePlayer, tieBanker).areas,
      areaOdds: odds,
    },
    table.playerBets.get(71)!,
  );
  assert.equal(tiePayment.realScore, 0);
  assert.equal(tiePayment.payout, 15000);
});

test("mode3 sampling keeps the publicly exposed first cards fixed", () => {
  const table = baseTable({ playMode: 3 });
  const natural = preparedFrom(table, [12, 3], [25, 8]);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 1000 }]);

  let calls = 0;
  const rng = () => {
    calls += 1;
    return 0.42;
  };
  const candidates = buildBaccaratCandidates(table, natural, undefined, {
    sampleCount: 24,
    rng,
  });
  assert.ok(calls > 0);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose,win");
  const remaining = table.deck.slice(natural.start);
  const remainingKey = [...remaining].sort((a, b) => a - b);
  for (const candidate of candidates) {
    const payload = candidate.payload as BaccaratControlPayload;
    assert.equal(payload.player[0], 12);
    assert.equal(payload.banker[0], 25);
    // Fixed cards must not duplicate physical shoe cards in the sample.
    assert.deepEqual(
      [...payload.workTail].sort((a, b) => a - b),
      remainingKey,
    );
  }
});

test("mode3 sampling never duplicates fixed visible cards in workTail", () => {
  const table = baseTable({ playMode: 3 });
  // Place the same ranks elsewhere so a naive overwrite would create duplicates.
  const natural = preparedFrom(table, [12, 3], [25, 8]);
  const start = natural.start;
  table.deck[start + 4] = 12;
  table.deck[start + 5] = 25;
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 1000 }]);

  const remaining = table.deck.slice(start);
  const remainingKey = [...remaining].sort((a, b) => a - b);
  const candidates = buildBaccaratCandidates(table, natural, undefined, {
    sampleCount: 48,
    rng: () => 0.17,
  });
  for (const candidate of candidates) {
    const payload = candidate.payload as BaccaratControlPayload;
    assert.equal(payload.workTail[0], 12);
    assert.equal(payload.workTail[2], 25);
    assert.deepEqual(
      [...payload.workTail].sort((a, b) => a - b),
      remainingKey,
    );
  }
});

test("finance selecting lose applies lose payload locally without committing fair proof", () => {
  const table = baseTable();
  const natural = preparedFrom(table, [0, 1], [2, 3]);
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
  natural.bankerExposure = [500_000, 0];
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const losePayload: BaccaratControlPayload = {
    player: [4, 5],
    banker: [6, 7],
    start: natural.start,
    consumed: 4,
    workTail: [4, 5, 6, 7, ...table.deck.slice(natural.start + 4)],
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

  const applied = applyBaccaratDecision(io as never, table, natural, decision);
  assert.deepEqual(applied.player, [4, 5]);
  assert.deepEqual(applied.banker, [6, 7]);
  assert.equal(table.preparedHand, applied);
  assert.deepEqual(table.deck.slice(natural.start, natural.start + 4), [4, 5, 6, 7]);
  assert.equal(applied.bankers, bankers);
  assert.deepEqual(applied.bankerExposure, [500_000, 0]);
  assert.notEqual(applied.bankerExposure, natural.bankerExposure);
  assert.equal(table.fairCodes?.get(table.inning), undefined);

  commitShoeHand(io as never, table, table.deck, natural.start, [
    "other_1",
    "other_2",
    "banker_1",
    "banker_2",
  ]);
  const proof = table.fairCodes?.get(table.inning);
  assert.ok(proof);
  assert.equal(JSON.parse(proof!.pokerList[natural.start].pokerInfo).index, 4);
  assert.equal(JSON.parse(proof!.pokerList[natural.start + 1].pokerInfo).index, 5);
  assert.equal(JSON.parse(proof!.pokerList[natural.start + 2].pokerInfo).index, 6);
  assert.equal(JSON.parse(proof!.pokerList[natural.start + 3].pokerInfo).index, 7);
});

test("natural revert restores preparedHand and shoe workTail", () => {
  const table = baseTable();
  const natural = preparedFrom(table, [0, 1], [2, 3]);
  const naturalTail = table.deck.slice(natural.start);
  table.preparedHand = natural;
  const losePayload: BaccaratControlPayload = {
    player: [4, 5],
    banker: [6, 7],
    start: natural.start,
    consumed: 4,
    workTail: [4, 5, 6, 7, ...table.deck.slice(natural.start + 4)],
    areaOdds: natural.areaOdds,
  };
  const io = { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {}, writeFairProof() {} };
  applyBaccaratDecision(io as never, table, natural, {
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
      payload: losePayload,
    },
  });
  assert.deepEqual(table.preparedHand!.player, [4, 5]);
  const restored = applyBaccaratDecision(io as never, table, natural, {
    selectedCandidateId: "natural",
    mode: "NATURAL",
    maxPayout: "0",
    decisionId: "reset",
    reason: "NATURAL",
    candidate: { id: "natural", mode: "NATURAL", betAmount: "0", payout: "0" },
  });
  assert.deepEqual(restored.player, [0, 1]);
  assert.deepEqual(restored.banker, [2, 3]);
  assert.deepEqual(table.deck.slice(natural.start), naturalTail);
  assert.equal(table.preparedHand, restored);
});

test("applyCycle commits fair proof once after PrePay (natural kept)", async () => {
  const table = baseTable();
  const natural = preparedFrom(table, [0, 1], [2, 3]);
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
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            throw new Error("selectBaccaratControl must not run before PrePay");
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
  const proof = table.fairCodes?.get(table.inning);
  assert.ok(proof);
  assert.equal(
    JSON.parse(proof!.pokerList[table.lastResult!.player.length ? natural.start : 0].pokerInfo)
      .index,
    table.deck[natural.start],
  );
  assert.deepEqual(table.lastResult.player, natural.player);
  assert.deepEqual(table.lastResult.banker, natural.banker);
});

test("same proofId replace path is refused after pending", () => {
  const table = baseTable();
  const io = {
    env: "prod",
    broadcast() {},
    writeFairProof() {},
  };
  beginFairHand(io as never, table, [], 0, undefined, {
    shoe: {
      cards: table.deck,
      viewers: [],
      actions: { 0: "other_1" },
    },
  });
  const first = table.fairCodes!.get(table.inning)!;
  assert.ok(first.proofId);
  const before = first.notarizationCode;
  table.deck[0] = (table.deck[0] + 1) % 52;
  beginFairHand(io as never, table, [], 0, undefined, {
    replace: true,
    shoe: {
      cards: table.deck,
      viewers: [],
      actions: { 0: "other_1" },
    },
  });
  const after = table.fairCodes!.get(table.inning)!;
  assert.equal(after, first);
  assert.equal(after.notarizationCode, before);
});

test("selectBaccaratControl asks finance and returns the selected lose candidate payload", async () => {
  const table = baseTable();
  const natural = preparedFrom(table, [0, 1], [2, 3]);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  let sawCandidates = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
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

  const decision = await selectBaccaratControl(io as never, table, natural, {
    sampleCount: 16,
    rng: () => 0.3,
  });
  assert.ok(decision);
  assert.equal(decision!.selectedCandidateId, "lose");
  assert.equal(decision!.mode, "PLAYER_LOSE");
  assert.ok(sawCandidates >= 2);
  const applied = applyBaccaratDecision(
    { ...io, writeFairProof() {}, forEachPlayer() {} } as never,
    table,
    natural,
    decision!,
  );
  const payload = decision!.candidate.payload as BaccaratControlPayload;
  assert.deepEqual(applied.player, payload.player);
  assert.deepEqual(applied.banker, payload.banker);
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
            return { roundId: "gg-test", gameId: 91001, agent: 7, level: 1, symbol: "x" };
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
  assert.deepEqual(table.lastResult.player, natural.player);
  assert.deepEqual(table.lastResult.banker, natural.banker);
  assert.ok(messages.includes(PUSH.SHOWDOWN_POKERS));
  assert.equal(financeCalls, 0);
});

test("applyCycle with human bets awaits prepay before SHOWDOWN_POKERS", async () => {
  const table = baseTable();
  const natural = preparedFrom(table, [0, 1], [2, 3]);
  table.preparedHand = natural;
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const order: string[] = [];
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectBaccaratControl must not run before PrePay");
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
  assert.deepEqual(table.lastResult.player, natural.player);
  assert.deepEqual(table.lastResult.banker, natural.banker);
});
