import test from "node:test";
import assert from "node:assert/strict";
import { roomRules } from "../../../game-server/src/games/mahjong/config";
import { OP, PROTOCOL } from "../../../game-server/src/games/mahjong/messages";
import * as engine from "../../../game-server/src/games/mahjong/engine";
import type {
  MahjongHand,
  MahjongPlayer,
  MahjongTable,
} from "../../../game-server/src/games/mahjong/types";
import { evaluate } from "../../../game-server/src/games/mahjong/hand";
import * as robot from "../../../game-server/src/games/mahjong/robot";
import {
  applyMahjongLateWinDecision,
  applySelfDrawBreak,
  buildMahjongLateWinCandidates,
  clearMahjongHuOfferFinance,
  estimateMahjongWinLiability,
  findMahjongLosePlan,
  findSelfDrawBreakCard,
  isDrawnVisibleToOwner,
  commitMahjongHuOffer,
  mahjongActiveFinanceRounds,
  reserveMahjongHuOffer,
  selectMahjongLateWin,
  voidMahjongActiveHuOffers,
  voidMahjongHuOffer,
} from "../../../game-server/src/core/control/seat-late-win";
import type { ControlDecision } from "../../../game-server/src/core/control/types";

const rules = roomRules({
  room_type: 26,
  play_mode: 1,
  ante: 100,
  finance_level: 1,
  game_number: 92026,
});

function mjPlayer(
  uid: number,
  pos: number,
  handCards: number[],
  opts: Partial<MahjongPlayer> & { bot?: boolean; point?: number } = {},
): MahjongPlayer {
  const point = opts.point ?? 5000;
  return {
    uid,
    pos,
    bot: opts.bot,
    member: {
      uid,
      pos,
      point,
      state: 2,
      bot: opts.bot,
      totalBet: 0,
    } as MahjongPlayer["member"],
    openingPoint: point,
    indices: handCards.map((_, i) => i),
    groupCards: [],
    playCards: [],
    flowers: 0,
    huRecord: [],
    details: [],
    delta: 0,
    totalFan: 0,
    roots: 0,
    redKongs: 0,
    ting: false,
    queType: 0,
    drawCount: 1,
    discardCount: 1,
    clientDiscard: false,
    serverDiscard: false,
    passedHu: false,
    claimedSmalls: [],
    ...opts,
    handCards: handCards.slice(),
    drawn: opts.drawn ?? handCards.at(-1)!,
  };
}

/** jsmj self-draw ready: [18,19,20,28,28] is a winning speed hand. */
function selfDrawTable(): { table: MahjongTable; human: MahjongPlayer; bots: MahjongPlayer[] } {
  const humanCards = [18, 19, 20, 28, 28];
  const botA = [18, 18, 19, 19, 20];
  const human = mjPlayer(71, 0, humanCards, { bot: false });
  const b1 = mjPlayer(72, 1, botA, { bot: true });
  const players = [human, b1];
  const hand: MahjongHand = {
    rules,
    behaviorVersion: 1,
    deck: Array.from({ length: 52 }, (_, i) => 18 + (i % 13)),
    index: 20,
    bankerPos: 0,
    birdCards: [],
    addFanCard: -1,
    players,
    events: [],
    publicIndices: new Set(),
    discardCount: 2,
    winners: [],
    offers: {},
    responses: {},
    viewers: new Set(players.map((p) => p.uid)),
    actorUid: human.uid,
    stage: "turn",
    time: Date.now(),
    deadline: Date.now() + 20000,
  };
  const table: MahjongTable = {
    roomId: 26001,
    roomType: 26,
    agentId: 7,
    ante: 100,
    carryMin: 2000,
    playMode: 1,
    currentInning: 2,
    phase: "playing",
    startAt: 0,
    dealerPos: 0,
    members: players.map((p) => p.member),
    observers: [],
    roomRules: rules,
    cfg: {
      game_number: 92026,
      finance_level: 1,
      game_room_config_id: 2604,
      name: "mahjong-late-win-test",
      room_type: 26,
      play_mode: 1,
      ante: 100,
    },
    hand,
  };
  return { table, human, bots: [b1] };
}

test("mahjong estimate counts robot→human payout and builds lose cancel plan", () => {
  const { table, human } = selfDrawTable();
  const target = { winners: [human], source: null, extra: {} };
  const estimate = estimateMahjongWinLiability(table, target);
  assert.ok(estimate.humanWinFromBots > 0);
  assert.ok(estimate.liability.payoutScore > estimate.liability.betScore);

  const plan = findMahjongLosePlan(table, target, estimate);
  assert.ok(plan);
  assert.ok(
    plan!.kind === "cancel_self_draw_break" || plan!.kind === "cancel_self_draw",
  );
  if (plan!.kind === "cancel_self_draw_break") {
    assert.ok(typeof plan.replacementCard === "number");
  }

  const candidates = buildMahjongLateWinCandidates(table, target);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose");
  const lose = candidates.find((c) => c.id === "lose")!;
  assert.equal(Number(lose.payout), Number(lose.betAmount));
});

test("mahjong dianpao lose plan only cancels human winners", () => {
  const { table, human, bots } = selfDrawTable();
  // Waiting hand: 4 tiles + discard from bot.
  human.handCards = [18, 19, 20, 28];
  human.indices = [0, 1, 2, 3];
  human.drawn = null;
  const source = bots[0]!;
  table.hand!.lastOut = { uid: source.uid, card: 28 };
  table.hand!.responses = { [human.uid]: { type: OP.HU, card: 28 } };
  table.hand!.stage = "response";
  const target = { winners: [human], source, extra: {} };
  const estimate = estimateMahjongWinLiability(table, target);
  assert.ok(estimate.humanWinFromBots > 0);
  const plan = findMahjongLosePlan(table, target, estimate);
  assert.deepEqual(plan, { kind: "cancel_dianpao", humanUids: [71] });
});

test("self-draw path cancels HU broadcast when pool selects PLAYER_LOSE", async () => {
  const { table, human } = selfDrawTable();
  const drawnBefore = human.drawn;
  // Drawn already broadcast to owner — late-win must PASS, not rewrite the tile.
  table.hand!.events.push({
    uid: human.uid,
    pos: human.pos,
    type: OP.DRAW,
    card: drawnBefore!,
    drawCard: drawnBefore!,
    inningRound: 0,
    paiList: human.handCards.slice(),
    groupCards: [],
    time: table.hand!.time,
  });
  assert.equal(isDrawnVisibleToOwner(table, human), true);
  const events: { id: number; type?: number }[] = [];
  let resolveFinance!: (value: unknown) => void;
  const financeGate = new Promise((resolve) => {
    resolveFinance = resolve;
  });

  const proto = PROTOCOL[rules.family];
  const io = {
    env: "dev",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-mj-round", gameId: 92026, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision(request: {
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            await financeGate;
            const lose = request.candidates.find((c) => c.id === "lose")!;
            return {
              code: 0,
              mode: lose.mode,
              selectedCandidateId: lose.id,
              maxPayout: lose.payout,
              decisionId: "decision-mj-lose",
              reason: "POOL_TIGHT_FALLBACK_LOSE",
            };
          },
        };
      },
    },
    broadcast() {},
    send(_ws: unknown, id: number, data: { type?: number }) {
      events.push({ id, type: data?.type });
    },
    sendUser() {},
    forEachPlayer(fn: (s: { userId: number; ws: number }) => void) {
      for (const p of table.hand!.players) fn({ userId: p.uid, ws: p.uid });
    },
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
  };

  const now = table.hand!.time;
  const task = engine.action(io as never, table, human.uid, { type: OP.HU, card: 28 }, now);
  assert.ok(task && typeof (task as Promise<void>).then === "function");
  assert.ok(table.hand?.controlTask);
  assert.ok(!events.some((e) => e.id === proto.event && e.type === OP.HU));

  // Re-entry while controlling reuses the same task.
  assert.equal(
    engine.action(io as never, table, human.uid, { type: OP.DISCARD, card: 28 }, now),
    table.hand?.controlTask,
  );
  assert.equal(engine.tick(io as never, table, now), table.hand?.controlTask);

  resolveFinance({});
  await task;

  assert.ok(!events.some((e) => e.id === proto.event && e.type === OP.HU));
  assert.equal(human.passedHu, true);
  assert.equal(human.huRecord.length, 0);
  assert.equal(table.hand?.forceRobotWinSoon, true);
  assert.equal(table.hand?.stage, "turn");
  assert.equal(table.hand?.controlTask, null);
  assert.equal(human.drawn, drawnBefore);
  assert.deepEqual(human.handCards, [18, 19, 20, 28, 28]);
});

test("visible drawn forces PASS plan and rejects silent wall swap", () => {
  const { table, human } = selfDrawTable();
  const drawn = human.drawn!;
  table.hand!.events.push({
    uid: human.uid,
    pos: human.pos,
    type: OP.DRAW,
    card: drawn,
    drawCard: drawn,
    inningRound: 0,
    paiList: human.handCards.slice(),
    groupCards: [],
    time: table.hand!.time,
  });
  const target = { winners: [human], source: null, extra: {} };
  assert.deepEqual(findMahjongLosePlan(table, target), { kind: "cancel_self_draw" });
  const replacement = findSelfDrawBreakCard(table, human);
  assert.ok(replacement != null);
  assert.equal(applySelfDrawBreak(table, human, replacement!), false);
  assert.equal(human.drawn, drawn);
});

test("cancel_self_draw_break replaces drawn so hand is no longer hu", () => {
  const { table, human } = selfDrawTable();
  const target = { winners: [human], source: null, extra: {} };
  const replacement = findSelfDrawBreakCard(table, human);
  assert.ok(replacement != null);
  const before = human.handCards.slice();
  assert.ok(
    evaluate(before, human.groupCards, rules, {
      selfDraw: true,
      queType: 0,
      ting: false,
    }),
  );
  assert.equal(isDrawnVisibleToOwner(table, human), false);
  assert.equal(applySelfDrawBreak(table, human, replacement!), true);
  assert.notDeepEqual(human.handCards, before);
  assert.equal(human.drawn, replacement);
  assert.equal(
    evaluate(human.handCards, human.groupCards, rules, {
      selfDraw: true,
      queType: 0,
      ting: false,
    }),
    null,
  );
});

test("clearMahjongHuOfferFinance drops mistaken mid-hand PrePay markers on pass", () => {
  const { table } = selfDrawTable();
  table.hand!.seatReserveOutcome = { kind: "seat-prepay", roomId: 1, inning: 1, payouts: [] };
  table.hand!.seatRejectedPrepayOutcome = { kind: "seat-prepay", roomId: 1, inning: 1, payouts: [] };
  clearMahjongHuOfferFinance(table);
  assert.equal(table.hand!.seatReserveOutcome, undefined);
  assert.equal(table.hand!.seatRejectedPrepayOutcome, undefined);
});

test("PASS on HU offer clears mid-hand PrePay markers so later funding can run", async () => {
  const { table, human } = selfDrawTable();
  const h = table.hand!;
  h.stage = "turn";
  h.actorUid = human.uid;
  h.offers = {};
  h.seatReserveOutcome = { kind: "leak", payout: "1.00" };
  h.seatRejectedPrepayOutcome = { kind: "leak", payout: "1.00" };
  // Turn-stage self-draw options include HU + PASS when evaluate wins.
  const io = {
    broadcast() {},
    send() {},
    sendUser() {},
    forEachPlayer() {},
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
  };
  await engine.action(io as never, table, human.uid, { type: OP.PASS }, h.time);
  assert.equal(human.passedHu, true);
  assert.equal(h.seatReserveOutcome, undefined);
  assert.equal(h.seatRejectedPrepayOutcome, undefined);
  assert.equal(h.mahjongHuOffer ?? null, null);
});

test("selectMahjongLateWin confirm path queries pool and does not PrePay the main hand", async () => {
  const { table, human } = selfDrawTable();
  const methods: string[] = [];
  const decision = await selectMahjongLateWin(
    {
      broadcast() {},
      wallet: {
        lotteryFor() {
          return {
            identity() {
              return { roundId: "gg-mj", gameId: 92026, agent: 7, level: 1, symbol: "x" };
            },
            async getPoolControlDecision(request: {
              candidates: { id: string; mode: string; payout: string }[];
            }) {
              methods.push("getPoolControlDecision");
              const natural = request.candidates.find((c) => c.id === "natural")!;
              return {
                code: 0,
                mode: natural.mode,
                selectedCandidateId: natural.id,
                maxPayout: natural.payout,
                decisionId: "ok",
                reason: "POOL_OK_NATURAL",
              };
            },
          };
        },
        async awaitReserveLottery() {
          methods.push("awaitReserveLottery");
          throw new Error("confirm-hu path must not PrePay main hand");
        },
      },
      sessionFor(uid: number) {
        return { userId: uid, bot: uid !== 71, currency: "CNY" };
      },
    },
    table,
    { winners: [human], source: null, extra: {} },
  );
  assert.ok(decision);
  assert.equal(decision!.selectedCandidateId, "natural");
  assert.deepEqual(methods, ["getPoolControlDecision"]);
});

test("reserveMahjongHuOffer locks a child round; voidMahjongHuOffer VOIDs only that child", async () => {
  const { table, human } = selfDrawTable();
  const methods: string[] = [];
  const rounds = new Set<object>();
  const io = {
    broadcast() {},
    wallet: {
      lotteryFor() {
        return {
          identity(_t: unknown, round: object) {
            rounds.add(round);
            return { roundId: "child-" + rounds.size, gameId: 92026, agent: 7, level: 1, symbol: "x" };
          },
          async bet(_t: unknown, round: object) {
            methods.push("bet");
            rounds.add(round);
            return { ok: true, balance: 0, betDigest: "d" };
          },
          async reserve(_t: unknown, round: object, _items: unknown, _outcome: unknown, opts: { timeoutSeconds?: number }) {
            methods.push("reserve:" + (opts?.timeoutSeconds || 0));
            rounds.add(round);
          },
          async settle(_t: unknown, round: object, _items: unknown, _outcome: unknown, opts: { mode?: string }) {
            methods.push("settle:" + (opts?.mode || ""));
            rounds.add(round);
            return { ok: true, balances: new Map() };
          },
          async getPoolControlDecision() {
            throw new Error("offer path must PrePay, not query");
          },
        };
      },
      async awaitReserveLottery(
        _t: unknown,
        round: object,
        _items: unknown,
        _outcome: unknown,
        opts: { timeoutSeconds?: number },
      ) {
        methods.push("awaitReserve:" + (opts?.timeoutSeconds || 0));
        rounds.add(round);
      },
      async awaitVoidLottery(_t: unknown, round: object) {
        methods.push("awaitVoid");
        rounds.add(round);
      },
    },
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
    log: { error() {} },
  };
  await reserveMahjongHuOffer(io as never, table, { winners: [human], source: null, extra: {} }, 15);
  assert.ok(table.hand!.mahjongHuOffer);
  assert.ok(methods.some((m) => m.startsWith("awaitReserve:") || m.startsWith("reserve:")));
  const child = table.hand!.mahjongHuOffer!.round;
  await voidMahjongHuOffer(io as never, table);
  assert.equal(table.hand!.mahjongHuOffer, null);
  assert.ok(methods.includes("awaitVoid") || methods.some((m) => m === "settle:VOID_REFUND"));
  assert.ok(rounds.has(child));
});

test("confirm-hu keeps child reserve active for renew; settle voids active offers", async () => {
  const { table, human } = selfDrawTable();
  const voids: object[] = [];
  const io = {
    broadcast() {},
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "c", gameId: 92026, agent: 7, level: 1, symbol: "x" };
          },
          async bet() {
            return { ok: true, balance: 0, betDigest: "d" };
          },
          async reserve() {},
          async settle(_t: unknown, round: object) {
            voids.push(round);
            return { ok: true, balances: new Map() };
          },
        };
      },
      async awaitReserveLottery() {},
      async awaitVoidLottery(_t: unknown, round: object) {
        voids.push(round);
      },
    },
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
    log: { error() {} },
  };
  await reserveMahjongHuOffer(io as never, table, { winners: [human], source: null, extra: {} }, 15);
  const child = table.hand!.mahjongHuOffer!.round;
  commitMahjongHuOffer(table);
  assert.equal(table.hand!.mahjongHuOffer, null);
  assert.equal(table.hand!.mahjongHuOffersActive?.length, 1);
  assert.ok(mahjongActiveFinanceRounds(table).includes(child));
  assert.ok(mahjongActiveFinanceRounds(table).includes(table.hand!));
  await voidMahjongActiveHuOffers(io as never, table);
  assert.equal(table.hand!.mahjongHuOffersActive?.length || 0, 0);
  assert.ok(voids.includes(child));
});

test("forceRobotWinSoon makes bot choose HU over PASS", () => {
  const chosen = robot.chooseAction({
    cards: [18, 19, 20, 28],
    options: [
      { type: OP.PASS },
      { type: OP.HU, card: 28 },
      { type: OP.PENG, card: 28 },
    ],
    family: "jsmj",
    forceRobotWinSoon: true,
  });
  assert.equal(chosen.type, OP.HU);
  assert.equal(chosen.card, 28);
});

test("dianpao lose cancels human but keeps bot winners", () => {
  const { table, human, bots } = selfDrawTable();
  human.handCards = [18, 19, 20, 28];
  human.indices = [0, 1, 2, 3];
  human.drawn = null;
  const bot = bots[0]!;
  bot.handCards = [18, 19, 20, 28];
  bot.indices = [4, 5, 6, 7];
  bot.drawn = null;
  const source = mjPlayer(74, 2, [1, 2, 3, 4], { bot: true });
  table.hand!.players.push(source);
  table.hand!.lastOut = { uid: source.uid, card: 28 };
  table.hand!.responses = {
    [human.uid]: { type: OP.HU, card: 28 },
    [bot.uid]: { type: OP.HU, card: 28 },
  };
  table.hand!.stage = "response";
  const target = { winners: [human, bot], source, extra: {} };
  const plan = findMahjongLosePlan(table, target);
  assert.deepEqual(plan, { kind: "cancel_dianpao", humanUids: [71] });
});

test("camp mahjong estimate sums robot→human payout across human winners", () => {
  const { table, human, bots } = selfDrawTable();
  human.handCards = [18, 19, 20, 28];
  human.indices = [0, 1, 2, 3];
  human.drawn = null;
  const human2 = mjPlayer(73, 3, [18, 19, 20, 28], { bot: false });
  human2.indices = [8, 9, 10, 11];
  const bot = bots[0]!;
  const source = mjPlayer(74, 2, [1, 2, 3, 4], { bot: true });
  table.hand!.players.push(human2, source);
  table.hand!.lastOut = { uid: source.uid, card: 28 };
  const one = estimateMahjongWinLiability(table, {
    winners: [human],
    source,
    extra: {},
  });
  const camp = estimateMahjongWinLiability(table, {
    winners: [human, human2],
    source,
    extra: {},
  });
  assert.ok(one.humanWinFromBots > 0);
  assert.ok(camp.humanWinFromBots >= one.humanWinFromBots);
  void bot;
});

test("enough pool keeps NATURAL and broadcasts HU", async () => {
  const { table, human } = selfDrawTable();
  const events: { id: number; type?: number }[] = [];
  const proto = PROTOCOL[rules.family];
  const io = {
    env: "dev",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-mj-ok", gameId: 92026, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision(request: {
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            const natural = request.candidates.find((c) => c.id === "natural")!;
            return {
              code: 0,
              mode: natural.mode,
              selectedCandidateId: natural.id,
              maxPayout: natural.payout,
              decisionId: "decision-mj-natural",
              reason: "PREFERRED_MODE",
            };
          },
        };
      },
    },
    broadcast() {},
    send(_ws: unknown, id: number, data: { type?: number }) {
      events.push({ id, type: data?.type });
    },
    sendUser() {},
    forEachPlayer(fn: (s: { userId: number; ws: number }) => void) {
      for (const p of table.hand!.players) fn({ userId: p.uid, ws: p.uid });
    },
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
  };

  const now = table.hand!.time;
  const task = engine.action(io as never, table, human.uid, { type: OP.HU, card: 28 }, now);
  await task;
  assert.ok(events.some((e) => e.id === proto.event && e.type === OP.HU));
  assert.ok(human.huRecord.length > 0);
});

test("mahjong timeout closing a live response window returns the showdown task", async () => {
  const { table, human, bots } = selfDrawTable();
  const source = bots[0]!;
  const hand = table.hand!;
  human.handCards = [18, 19, 20, 28];
  human.indices = [0, 1, 2, 3];
  human.drawn = null;
  hand.stage = "response";
  hand.lastOut = { uid: source.uid, card: 28 };
  hand.offers = {
    [human.uid]: [{ type: OP.HU, card: 28 }],
    [source.uid]: [{ type: OP.PASS }],
  };
  hand.responses = { [human.uid]: { type: OP.HU, card: 28 } };
  const io = {
    env: "dev",
    wallet: {
      lotteryFor: () => ({
        identity: () => ({ roundId: "mj-timeout", gameId: 92026, agent: 7, level: 1 }),
        async getPoolControlDecision(request: { candidates: { id: string; mode: string; payout: string }[] }) {
          const natural = request.candidates.find((c) => c.id === "natural")!;
          return { code: 0, mode: natural.mode, selectedCandidateId: natural.id, maxPayout: natural.payout, decisionId: "mj-timeout", reason: "NATURAL" };
        },
      }),
    },
    broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {},
    sessionFor: (uid: number) => ({ userId: uid, bot: uid !== human.uid, currency: "CNY" }),
  };
  const result = engine.tick(io as never, table, hand.deadline);
  const task = hand.controlTask;
  try {
    assert.ok(task);
    assert.equal(result, task, "the automatic response must not detach the final hu");
    await result;
    assert.ok(human.huRecord.length > 0);
  } finally {
    await task;
  }
});

test("selectMahjongLateWin returns null without lottery route", async () => {
  const { table, human } = selfDrawTable();
  delete table.cfg!.finance_level;
  const decision = await selectMahjongLateWin(
    {
      broadcast() {},
      wallet: {
        lotteryFor() {
          return {
            identity() {
              return { roundId: "x", gameId: 1, agent: 1, level: 1, symbol: "x" };
            },
            async getPoolControlDecision() {
              throw new Error("should not call");
            },
          };
        },
      },
      log: { warn() {} },
    },
    table,
    { winners: [human], source: null, extra: {} },
  );
  assert.equal(decision, null);
});

test("applyMahjongLateWinDecision reads lose payload", () => {
  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: "1.00",
    decisionId: "d",
    reason: "x",
    candidate: {
      id: "lose",
      mode: "PLAYER_LOSE",
      betAmount: "1.00",
      payout: "1.00",
      payload: { plan: { kind: "cancel_self_draw_break", replacementCard: 21 } },
    },
  };
  assert.deepEqual(applyMahjongLateWinDecision(decision), {
    kind: "cancel_self_draw_break",
    replacementCard: 21,
  });
  assert.equal(
    applyMahjongLateWinDecision({ ...decision, selectedCandidateId: "natural" }),
    null,
  );
});
