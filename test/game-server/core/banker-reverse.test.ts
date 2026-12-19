import test from "node:test";
import assert from "node:assert/strict";
import config from "../../../game-server/src/games/baccarat/config";
import { configuredOdds } from "../../../game-server/src/games/baccarat/odds";
import { winningAreas } from "../../../game-server/src/games/baccarat/rules";
import type { BaccaratPrepared, BaccaratTable } from "../../../game-server/src/games/baccarat/types";
import { applyCycle, makeShoe } from "../../../game-server/src/games/baccarat/engine";
import {
  bankerTableLiability,
  buildBaccaratBankerCandidates,
  buildBaccaratCandidates,
  calculateBaccaratPayment,
  hasHumanBanker,
  hasHumanBets,
  humanBankerNet,
  humanLiability,
  selectBaccaratBankerControl,
  selectBaccaratControl,
  type BaccaratControlPayload,
} from "../../../game-server/src/core/control/hundred/index";
import { systemLiability } from "../../../game-server/src/core/control/hundred/baccarat-candidates";
import type { HundredBankerAllocation } from "../../../game-server/src/core/hundred/card-shoe/types";
import type { WalletSession } from "../../../game-server/src/wallet/types";
import { PUSH } from "../../../game-server/src/messages";

function areaOdds() {
  return configuredOdds(config);
}

function baseTable(overrides: Partial<BaccaratTable> = {}): BaccaratTable {
  const deck = makeShoe(1);
  return {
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
  } as BaccaratTable;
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

function bankerAlloc(
  session: WalletSession,
  opts: { cap?: number; denominator?: number; bankerType?: number } = {},
): HundredBankerAllocation {
  const bankerType = opts.bankerType ?? 1;
  const cap = opts.cap ?? 1_000_000;
  const denominator = opts.denominator ?? cap;
  return {
    entry: {
      uid: Number(session.userId),
      name: "banker",
      icon: "",
      session,
      bankerType: bankerType as 1 | 2,
      amount: Math.max(cap, 1_000_000),
      maxWinLoseAmount: Math.max(cap, 1_000_000),
      bankerCount: 10,
      totalBankerCount: 0,
      totalWinLoseAmount: 0,
      onBanker: true,
      order: 1,
    },
    cap,
    denominator,
    bankerType,
  };
}

function settlementsFor(
  table: BaccaratTable,
  player: readonly number[],
  banker: readonly number[],
) {
  const { areas, p, b } = winningAreas(player, banker);
  const result = {
    player: player.slice(),
    banker: banker.slice(),
    areas,
    p,
    b,
    areaOdds: areaOdds(),
  };
  const settlements = new Map<number, ReturnType<typeof calculateBaccaratPayment>>();
  for (const [uid, bets] of table.playerBets) {
    if (!bets.length) continue;
    settlements.set(uid, calculateBaccaratPayment(table, result, bets));
  }
  return settlements;
}

test("bankerTableLiability: RPC net equals max(0, bankerNet)", () => {
  assert.deepEqual(bankerTableLiability(2000, 10000), {
    betScore: 10000,
    payoutScore: 12000,
  });
  assert.deepEqual(bankerTableLiability(-5000, 10000), {
    betScore: 10000,
    payoutScore: 10000,
  });
  assert.deepEqual(bankerTableLiability(500, 0), {
    betScore: 1,
    payoutScore: 501,
  });
});

test("no human banker: systemLiability matches bettor口径", () => {
  const table = baseTable();
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [
    { areaId: 1, total: 10000 },
    { areaId: 2, total: 5000 },
  ]);
  const player = [0, 1];
  const banker = [2, 3];
  const bettor = humanLiability(table, player, banker, areaOdds());
  const system = systemLiability(table, player, banker, areaOdds());
  assert.equal(hasHumanBanker(table), false);
  assert.deepEqual(system, bettor);
});

test("human banker win/lose nets from bot stakes", () => {
  const table = baseTable();
  const botBettor = { userId: 72, bot: true, currency: "CNY" };
  const humanBanker = { userId: 80, bot: false, currency: "CNY" };
  table.playerSessions!.set(72, botBettor);
  table.playerBets.set(72, [{ areaId: 1, total: 100000 }]);

  const natural = preparedFrom(table, [0, 1], [2, 3]);
  natural.bankers = [bankerAlloc(humanBanker)];
  table.preparedHand = natural;
  assert.equal(hasHumanBanker(table), true);

  const bankerWinPlayer = [0, 1];
  const bankerWinBanker = [2, 3];
  assert.equal(winningAreas(bankerWinPlayer, bankerWinBanker).areas[0], 2);
  const winBankerNet = humanBankerNet(
    table,
    settlementsFor(table, bankerWinPlayer, bankerWinBanker),
    table.config.bankerAreas,
  );
  assert.equal(winBankerNet, 100000);
  assert.deepEqual(bankerTableLiability(winBankerNet, 100000), {
    betScore: 100000,
    payoutScore: 200000,
  });

  const pwPlayer = [6, 7];
  const pwBanker = [0, 1];
  assert.equal(winningAreas(pwPlayer, pwBanker).areas[0], 1);
  const loseBankerNet = humanBankerNet(
    table,
    settlementsFor(table, pwPlayer, pwBanker),
    table.config.bankerAreas,
  );
  assert.equal(loseBankerNet, -100000);
  assert.ok(loseBankerNet < winBankerNet);
  assert.deepEqual(bankerTableLiability(loseBankerNet, 100000), {
    betScore: 100000,
    payoutScore: 100000,
  });
});

test("bot banker entries are excluded from humanBankerNet", () => {
  const table = baseTable();
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);
  const natural = preparedFrom(table, [6, 7], [0, 1]);
  natural.bankers = [bankerAlloc({ userId: 90, bot: true, currency: "CNY" })];
  table.preparedHand = natural;
  assert.equal(hasHumanBanker(table), false);
  const net = humanBankerNet(
    table,
    settlementsFor(table, natural.player, natural.banker),
    table.config.bankerAreas,
  );
  assert.equal(net, 0);
});

test("rule1: human banker + human bets → selectBaccaratControl returns null / applyCycle skips finance", async () => {
  const table = baseTable();
  const humanBettor = { userId: 71, bot: false, currency: "CNY", agentId: 7 };
  const humanBanker = { userId: 80, bot: false, currency: "CNY" };
  table.playerSessions!.set(71, humanBettor);
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);
  assert.equal(hasHumanBets(table), true);

  const natural = preparedFrom(table, [0, 1], [2, 3]);
  natural.bankers = [bankerAlloc(humanBanker)];
  table.preparedHand = natural;
  assert.equal(hasHumanBanker(table), true);

  let financeCalls = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            financeCalls += 1;
            return { code: 0, mode: "NATURAL", selectedCandidateId: "natural" };
          },
        };
      },
      bankerResult(
        _table: unknown,
        item: { session: WalletSession; score: number; cap: number },
      ) {
        return {
          session: item.session,
          netScore: item.score,
          payout: Math.abs(item.score) + item.score,
          carry: { token: "t", tableKey: "k", revision: 1 },
          record: { banker: true, score: item.score, cap: item.cap },
        };
      },
      reserveLottery() {},
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer() {},
    writeFairProof() {},
    log: { error() {}, warn() {} },
  };

  assert.equal(await selectBaccaratControl(io as never, table, natural), null);
  assert.equal(await selectBaccaratBankerControl(io as never, table, natural), null);

  const result = applyCycle(io as never, table, 4);
  assert.ok(result && typeof (result as Promise<unknown>).then === "function");
  await result;
  assert.equal(financeCalls, 0);
  assert.deepEqual(table.lastResult?.player, natural.player);
  assert.deepEqual(table.lastResult?.banker, natural.banker);
});

test("rule2: human banker + bot-only bets → banker candidates minimize bankerNet on lose", () => {
  const table = baseTable();
  const botBettor = { userId: 72, bot: true, currency: "CNY" };
  const humanBanker = { userId: 80, bot: false, currency: "CNY" };
  table.playerSessions!.set(72, botBettor);
  table.playerBets.set(72, [{ areaId: 1, total: 200000 }]);
  assert.equal(hasHumanBets(table), false);

  // Natural: banker wins so bankerNet is high (system must cover).
  const natural = preparedFrom(table, [0, 1], [2, 3]);
  assert.equal(winningAreas(natural.player, natural.banker).areas[0], 2);
  natural.bankers = [bankerAlloc(humanBanker)];
  table.preparedHand = natural;

  const candidates = buildBaccaratBankerCandidates(table, natural, {
    sampleCount: 48,
    rng: () => 0.37,
  });
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose,win");
  const lose = candidates.find((c) => c.id === "lose")!;
  const win = candidates.find((c) => c.id === "win")!;
  assert.ok(lose.payout <= win.payout);

  const losePayload = lose.payload as BaccaratControlPayload;
  const winPayload = win.payload as BaccaratControlPayload;
  const loseNet = humanBankerNet(
    table,
    settlementsFor(table, losePayload.player, losePayload.banker),
    table.config.bankerAreas,
  );
  const winNet = humanBankerNet(
    table,
    settlementsFor(table, winPayload.player, winPayload.banker),
    table.config.bankerAreas,
  );
  assert.ok(
    loseNet <= winNet,
    `expected lose bankerNet (${loseNet}) <= win bankerNet (${winNet})`,
  );
});

test("rule2: selectBaccaratBankerControl asks finance and can pick lose", async () => {
  const table = baseTable();
  const botBettor = { userId: 72, bot: true, currency: "CNY" };
  const humanBanker = { userId: 80, bot: false, currency: "CNY" };
  table.playerSessions!.set(72, botBettor);
  table.playerBets.set(72, [{ areaId: 1, total: 200000 }]);

  const natural = preparedFrom(table, [0, 1], [2, 3]);
  natural.bankers = [bankerAlloc(humanBanker)];
  table.preparedHand = natural;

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
            userId?: number;
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            sawCandidates = request.candidates.length;
            assert.equal(request.preferredMode, "NATURAL");
            assert.equal(request.userId, 80);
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

  assert.equal(await selectBaccaratControl(io as never, table, natural), null);
  const decision = await selectBaccaratBankerControl(io as never, table, natural, {
    sampleCount: 16,
    rng: () => 0.3,
  });
  assert.ok(decision);
  assert.equal(decision!.selectedCandidateId, "lose");
  assert.equal(decision!.mode, "PLAYER_LOSE");
  assert.ok(sawCandidates >= 2);
});

test("regression: no human banker + human bets still uses player-side candidates", () => {
  const table = baseTable();
  table.playerSessions!.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);
  assert.equal(hasHumanBanker(table), false);
  assert.equal(hasHumanBets(table), true);

  const natural = preparedFrom(table, [0, 1], [2, 3]);
  table.preparedHand = natural;
  const candidates = buildBaccaratCandidates(table, natural, undefined, {
    sampleCount: 8,
    rng: () => 0.2,
  });
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose,win");
  const naturalLiab = humanLiability(table, natural.player, natural.banker, areaOdds());
  assert.equal(candidates[0]!.betAmount, String((naturalLiab.betScore / 100).toFixed(2)));
});

test("rule2 applyCycle PrePays first; success path has no getPoolControlDecision", async () => {
  const table = baseTable();
  const botBettor = { userId: 72, bot: true, currency: "CNY" };
  const humanBanker = { userId: 80, bot: false, currency: "CNY" };
  table.playerSessions!.set(72, botBettor);
  table.playerBets.set(72, [{ areaId: 1, total: 50000 }]);
  assert.equal(hasHumanBets(table), false);

  const natural = preparedFrom(table, [0, 1], [2, 3]);
  natural.bankers = [bankerAlloc(humanBanker)];
  table.preparedHand = natural;

  const order: string[] = [];
  const messages: number[] = [];
  let financeCalls = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            financeCalls += 1;
            order.push("finance");
            return { code: 0, mode: "NATURAL", selectedCandidateId: "natural" };
          },
        };
      },
      bankerResult(
        _table: unknown,
        item: { session: WalletSession; score: number; cap: number },
      ) {
        return {
          session: item.session,
          netScore: item.score,
          payout: Math.abs(item.score) + item.score,
          carry: { token: "t", tableKey: "k", revision: 1 },
          record: { banker: true, score: item.score, cap: item.cap },
        };
      },
      async awaitReserveLottery() {
        order.push("reserve");
      },
    },
    broadcast(id: number) {
      messages.push(id);
      if (id === PUSH.SHOWDOWN_POKERS) order.push("showdown");
    },
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 72, bot: true });
    },
    writeFairProof() {},
    log: { error() {}, warn() {} },
  };

  const result = applyCycle(io as never, table, 4);
  assert.ok(result && typeof (result as Promise<unknown>).then === "function");
  await result;
  // Product: PrePay natural first; open-reveal no longer asks pool control on success.
  assert.deepEqual(order, ["reserve", "showdown"]);
  assert.equal(financeCalls, 0);
  assert.ok(messages.includes(PUSH.SHOWDOWN_POKERS));
  assert.deepEqual(table.lastResult?.player, natural.player);
  assert.deepEqual(table.lastResult?.banker, natural.banker);
});

test("rule2 applyCycle PrePay failure forceLoses from local banker lose candidate", async () => {
  const table = baseTable();
  const botBettor = { userId: 72, bot: true, currency: "CNY" };
  const humanBanker = { userId: 80, bot: false, currency: "CNY" };
  table.playerSessions!.set(72, botBettor);
  table.playerBets.set(72, [{ areaId: 1, total: 50000 }]);

  const natural = preparedFrom(table, [0, 1], [2, 3]);
  natural.bankers = [bankerAlloc(humanBanker)];
  table.preparedHand = natural;
  assert.equal(winningAreas(natural.player, natural.banker).areas[0], 2);

  const order: string[] = [];
  let financeCalls = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 91001, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            financeCalls += 1;
            return { code: 0, mode: "NATURAL", selectedCandidateId: "natural" };
          },
        };
      },
      bankerResult(
        _table: unknown,
        item: { session: WalletSession; score: number; cap: number },
      ) {
        return {
          session: item.session,
          netScore: item.score,
          payout: Math.abs(item.score) + item.score,
          carry: { token: "t", tableKey: "k", revision: 1 },
          record: { banker: true, score: item.score, cap: item.cap },
        };
      },
      async awaitReserveLottery() {
        order.push("reserve");
        throw Object.assign(new Error("prepay failed"), { code: 8 });
      },
    },
    broadcast(id: number) {
      if (id === PUSH.SHOWDOWN_POKERS) order.push("showdown");
    },
    sendUser() {},
    send() {},
    forEachPlayer(fn: (session: { userId: number; bot?: boolean }) => void) {
      fn({ userId: 72, bot: true });
    },
    writeFairProof() {},
    log: { error() {}, warn() {} },
  };

  await applyCycle(io as never, table, 4);
  assert.deepEqual(order, ["reserve", "showdown"]);
  assert.equal(financeCalls, 0);
  assert.ok(table.lastResult);
  // Local lose candidate: banker loses to player (area 1), no finance rewrite.
  assert.equal(table.lastResult!.areas[0], 1);
});
