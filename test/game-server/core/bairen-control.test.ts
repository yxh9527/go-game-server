import test from "node:test";
import assert from "node:assert/strict";
import config, { roomRules } from "../../../game-server/src/games/hundred-niuniu/config";
import adapter, {
  createHand,
  resampleHand,
  betNet,
  positions,
} from "../../../game-server/src/games/hundred-niuniu/hand";
import * as engine from "../../../game-server/src/games/hundred-niuniu/engine";
import {
  applyBairenDecision,
  buildBairenCandidates,
  hasHumanBets,
  humanLiability,
  selectBairenControl,
  type BairenControlPayload,
} from "../../../game-server/src/core/control/hundred/bairen-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";
import type { HundredNiuTable, HundredNiuHand } from "../../../game-server/src/games/hundred-niuniu/types";
import type { BairenEngineTable } from "../../../game-server/src/core/hundred/bairen/types";
import { createBairenEngine } from "../../../game-server/src/core/hundred/bairen/engine";
import { beginFairHand } from "../../../game-server/src/core/fair/fair-code";
import { PUSH } from "../../../game-server/src/messages";
import blackjackAdapter, {
  createHand as createBlackjackHand,
  resampleHand as resampleBlackjack,
  newShoe,
} from "../../../game-server/src/games/hundred-blackjack/hand";
import blackjackConfig, {
  roomRules as blackjackRules,
} from "../../../game-server/src/games/hundred-blackjack/config";
import type { HundredBlackjackTable } from "../../../game-server/src/games/hundred-blackjack/types";
import {
  createHand as createMahjongHand,
  resampleHand as resampleMahjong,
} from "../../../game-server/src/games/hundred-mahjong/hand";
import mahjongConfig, {
  roomRules as mahjongRules,
} from "../../../game-server/src/games/hundred-mahjong/config";
import type { HundredMahjongTable } from "../../../game-server/src/games/hundred-mahjong/types";

function niuTable(mode = 1, overrides: Partial<HundredNiuTable> = {}): HundredNiuTable {
  const rules = roomRules({ play_mode: mode, game_room_config_id: 102 });
  return {
    roomId: 52001,
    roomType: 52,
    roomIndex: 1,
    gameId: "hundred-niuniu",
    kind: "hundred",
    agentId: 7,
    inning: 3,
    state: engine.PHASE.BETTING,
    playMode: mode,
    people: 1,
    tick: 0,
    visitors: new Set(),
    playerBets: new Map(),
    playerSessions: new Map(),
    totalBetsByArea: Object.fromEntries(adapter.areaIds.map((id) => [id, 0])),
    ways: config.initialWays(),
    boardTypeStats: {},
    typeHistory: [],
    systemInningScore: 0,
    systemTodayTotalScore: 0,
    cardColor: 0,
    phaseEndsAt: 0,
    hand: null,
    config,
    rules,
    cfg: {
      game_number: 92052,
      finance_level: 1,
      play_mode: mode,
      room_index: 1,
      game_room_config_id: 102,
    },
    ...overrides,
  } as HundredNiuTable;
}

test("niuniu liability: win pays reserved+net; lose keeps reserved-stake path", () => {
  const table = niuTable(1);
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerSessions.set(72, { userId: 72, bot: true, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);
  table.playerBets.set(72, [{ areaId: 1, total: 99999 }]);

  const winHand = {
    cards: { a: [0, 1, 2, 3, 4], b: [5, 6, 7, 8, 9], c: [10, 11, 12, 13, 14], banker: [15, 16, 17, 18, 19] },
    ranks: Object.fromEntries(
      positions.map((key) => [
        key,
        key === "a"
          ? { niuType: 10, cards: [], key: [], niuCards: [], leftCards: [] }
          : { niuType: 0, cards: [], key: [], niuCards: [], leftCards: [] },
      ]),
    ),
    winningAreas: [1, 5, 6],
    betReserveFactor: 10,
    areaOdds: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
    dealt: [],
    publicIndices: new Set<number>(),
    createdAt: 0,
  } as unknown as HundredNiuHand;

  // Force a known payout via betNet: area 1 wins with factor-10 fixed-odds path when factor!==10... 
  // With factor 10, uses multiplier path. Simpler: use factor 1 fixed odds.
  winHand.betReserveFactor = 1;
  const win = humanLiability(table as BairenEngineTable, winHand, adapter);
  assert.equal(win.betScore, 10000);
  const winNet = betNet(winHand, { areaId: 1, total: 10000 }, winHand.areaOdds!);
  assert.equal(winNet, 10000);
  assert.equal(win.payoutScore, 10000 + winNet);

  const loseHand = {
    ...winHand,
    winningAreas: [4, 5, 6],
  } as HundredNiuHand;
  const lose = humanLiability(table as BairenEngineTable, loseHand, adapter);
  assert.equal(lose.betScore, 10000);
  const loseNet = betNet(loseHand, { areaId: 1, total: 10000 }, loseHand.areaOdds!);
  assert.equal(loseNet, -10000);
  assert.equal(lose.payoutScore, 10000 + loseNet);
  assert.ok(lose.payoutScore < win.payoutScore);
});

test("niuniu tenfold reserve never multiplies a losing stake", () => {
  const hand = {
    winningAreas: [4, 5, 6],
    betReserveFactor: 10,
    ranks: Object.fromEntries(
      positions.map((key) => [key, { niuType: 10, cards: [], key: [], niuCards: [], leftCards: [] }]),
    ),
    specialPayoutMultiple: 10,
  } as unknown as HundredNiuHand;

  assert.equal(betNet(hand, { areaId: 1, total: 40000 }, { 1: 1 }), -40000);
});

test("niuniu resample keeps visibleCount cards per seat", () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.41);
  natural.areaOdds = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 };
  natural.betReserveFactor = 10;
  const visibleCount = table.rules.visibleCount;
  assert.equal(visibleCount, 3);

  let calls = 0;
  const rng = () => {
    calls += 1;
    return 0.17;
  };
  const resampled = resampleHand(table, natural, rng);
  assert.ok(calls > 0);
  for (const key of positions) {
    assert.deepEqual(resampled.cards[key].slice(0, visibleCount), natural.cards[key].slice(0, visibleCount));
    assert.equal(resampled.cards[key].length, 5);
  }
  assert.equal(resampled.areaOdds, natural.areaOdds);
  assert.equal(resampled.betReserveFactor, natural.betReserveFactor);
  const all = positions.flatMap((key) => resampled.cards[key]);
  assert.equal(new Set(all).size, 20);
});

test("finance selecting lose replaces table.hand without committing fair proof", async () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.33);
  natural.areaOdds = Object.fromEntries(adapter.areaIds.map((id) => [id, 1]));
  natural.betReserveFactor = 1;
  table.hand = natural;
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const loseHand = resampleHand(table, natural, () => 0.91);
  loseHand.winningAreas = [4, 5, 6];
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
      payload: { hand: loseHand } satisfies BairenControlPayload,
    },
  };
  let writes = 0;
  const io = {
    env: "prod",
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer() {},
    writeFairProof() {
      writes += 1;
    },
  };
  const applied = applyBairenDecision(io as never, table as BairenEngineTable, adapter, natural, decision);
  assert.equal(applied, loseHand);
  assert.equal(table.hand, loseHand);
  assert.deepEqual(table.hand!.winningAreas, [4, 5, 6]);
  assert.equal(writes, 0);
  assert.equal(table.fairCodes?.get(table.inning), undefined);
});

test("no human bets: selectBairenControl skips finance", async () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.22);
  natural.areaOdds = Object.fromEntries(adapter.areaIds.map((id) => [id, 1]));
  table.hand = natural;
  table.playerSessions.set(72, { userId: 72, bot: true, currency: "CNY" });
  table.playerBets.set(72, [{ areaId: 1, total: 5000 }]);
  assert.equal(hasHumanBets(table as BairenEngineTable), false);

  let financeCalls = 0;
  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-test", gameId: 92052, agent: 7, level: 1, symbol: "x" };
          },
          getPoolControlDecision() {
            financeCalls += 1;
            return { code: 0 };
          },
        };
      },
    },
    broadcast() {},
    sendUser() {},
    send() {},
    forEachPlayer() {},
  };
  const decision = await selectBairenControl(io as never, table as BairenEngineTable, adapter, natural);
  assert.equal(decision, null);
  assert.equal(financeCalls, 0);
});

test("tick SHOWDOWN awaits prepay before SHOWDOWN_POKERS broadcast", async () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.28);
  natural.areaOdds = Object.fromEntries(adapter.areaIds.map((id) => [id, 1]));
  natural.betReserveFactor = 1;
  table.hand = natural;
  table.state = engine.PHASE.BETTING;
  table.phaseEndsAt = 0;
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const order: string[] = [];
  let resolvePrepay!: (value: unknown) => void;
  const prepayGate = new Promise((resolve) => {
    resolvePrepay = resolve;
  });

  const io = {
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 92052, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectBairenControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery() {
        order.push("prepay");
        await prepayGate;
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

  const task = engine.tick(io as never, table, Date.now(), { wallet: io.wallet });
  assert.ok(task && typeof (task as Promise<void>).then === "function");
  assert.equal(table.state, engine.PHASE.SHOWDOWN);
  assert.ok(table.hand?.controlTask);
  assert.ok(!order.includes("broadcast"));
  assert.ok(!order.includes("prepay") || order[0] === "prepay");

  // Re-entry while controlling must no-op.
  assert.equal(engine.tick(io as never, table, Date.now(), { wallet: io.wallet }), undefined);

  resolvePrepay({});
  await task;
  assert.deepEqual(order, ["prepay", "broadcast"]);
  assert.equal(table.hand?.controlTask, null);
});

test("tick SHOWDOWN commits fair proof once after PrePay-fail forceLose", async () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.28);
  natural.areaOdds = Object.fromEntries(adapter.areaIds.map((id) => [id, 1]));
  natural.betReserveFactor = 1;
  // Force natural to be a player-area win so the lose sample is strictly cheaper.
  natural.winningAreas = [1, 5, 6];
  table.hand = natural;
  table.state = engine.PHASE.BETTING;
  table.phaseEndsAt = 0;
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY", agentId: 7 });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const loseHand = resampleHand(table, natural, () => 0.91);
  loseHand.winningAreas = [4, 5, 6];
  const controlled = createBairenEngine({
    ...adapter,
    resampleHand: () => loseHand,
  });

  let writes = 0;
  const io = {
    env: "prod",
    log: { error() {} },
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-round", gameId: 92052, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            throw new Error("selectBairenControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery() {
        throw Object.assign(new Error("pool short"), { code: "NO_ENOUGH_POOL" });
      },
      reserveLottery() {
        throw Object.assign(new Error("pool short"), { code: "NO_ENOUGH_POOL" });
      },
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
  const task = controlled.tick(io as never, table, Date.now(), { wallet: io.wallet });
  await task;
  assert.equal(writes, 1);
  assert.equal(table.hand, loseHand);
  const proof = table.fairCodes?.get(table.inning);
  assert.ok(proof);
  const deal = loseHand.fairDeal!;
  assert.equal(JSON.parse(proof!.pokerList[deal.start].pokerInfo).index, deal.cards[deal.start]);
  assert.equal(
    JSON.parse(proof!.pokerList[deal.start + 1].pokerInfo).index,
    deal.cards[deal.start + 1],
  );
  assert.deepEqual(deal.cards.slice(deal.start, deal.start + 20), loseHand.dealt);
  assert.notEqual(loseHand, natural);
  assert.notDeepEqual(loseHand.dealt, natural.dealt);
});

test("same proofId replace path is refused after pending", () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.11);
  const io = {
    env: "prod",
    broadcast() {},
    writeFairProof() {},
  };
  beginFairHand(io as never, table as never, [], 0, undefined, {
    shoe: {
      cards: natural.fairDeal!.cards,
      viewers: [],
      actions: Object.fromEntries(natural.fairDeal!.actions.map((action, i) => [i, action])),
    },
  });
  const first = table.fairCodes!.get(table.inning)!;
  assert.ok(first.proofId);
  const before = first.notarizationCode;
  const swapped = natural.fairDeal!.cards.slice();
  swapped[0] = (swapped[0]! + 1) % 52;
  beginFairHand(io as never, table as never, [], 0, undefined, {
    replace: true,
    shoe: {
      cards: swapped,
      viewers: [],
      actions: Object.fromEntries(natural.fairDeal!.actions.map((action, i) => [i, action])),
    },
  });
  const after = table.fairCodes!.get(table.inning)!;
  assert.equal(after, first);
  assert.equal(after.notarizationCode, before);
});

test("buildBairenCandidates returns natural/lose/win with sampling", () => {
  const table = niuTable(1);
  const natural = createHand(table, () => 0.55);
  natural.areaOdds = Object.fromEntries(adapter.areaIds.map((id) => [id, 1]));
  natural.betReserveFactor = 1;
  table.hand = natural;
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 10000 }]);

  const candidates = buildBairenCandidates(table as BairenEngineTable, natural, adapter, undefined, {
    sampleCount: 32,
    rng: () => 0.37,
  });
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose,win");
  assert.ok(Number(candidates[1].payout) <= Number(candidates[0].payout));
  assert.ok(Number(candidates[2].payout) >= Number(candidates[0].payout));
});

test("blackjack resample keeps each seat's first card", () => {
  const rules = blackjackRules({ play_mode: 0, game_room_config_id: 6001 });
  const table = {
    roomId: 60001,
    roomType: 60,
    kind: "hundred",
    config: blackjackConfig,
    rules,
    state: 2,
    inning: 1,
    hand: null,
  } as unknown as HundredBlackjackTable;
  newShoe(table, () => 0.11);
  const natural = createBlackjackHand(table, () => 0.22);
  natural.areaOdds = Object.fromEntries(blackjackAdapter.areaIds.map((id) => [id, 1]));
  const resampled = resampleBlackjack(table, natural, () => 0.63);
  for (const key of ["a", "b", "c", "banker"] as const) {
    assert.equal(resampled.cards[key][0], natural.cards[key][0]);
  }
  assert.equal(resampled.areaOdds, natural.areaOdds);
});

test("mahjong resample keeps player[0] and banker[0]", () => {
  const rules = mahjongRules({ play_mode: 0, game_room_config_id: 1 });
  const table = {
    roomId: 62001,
    roomType: 62,
    kind: "hundred",
    config: mahjongConfig,
    rules,
    state: 2,
    inning: 1,
    hand: null,
  } as unknown as HundredMahjongTable;
  const natural = createMahjongHand(table, () => 0.19);
  natural.areaOdds = Object.fromEntries(
    Array.from({ length: 11 }, (_, i) => [i + 1, 1]),
  );
  const resampled = resampleMahjong(table, natural, () => 0.44);
  assert.equal(resampled.player[0], natural.player[0]);
  assert.equal(resampled.banker[0], natural.banker[0]);
  assert.equal(resampled.areaOdds, natural.areaOdds);
});
