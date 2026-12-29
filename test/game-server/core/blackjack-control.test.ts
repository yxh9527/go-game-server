import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { roomRules } from "../../../game-server/src/games/blackjack/config";
import { STATE, PUSH as MSG, ACTION } from "../../../game-server/src/games/blackjack/messages";
import * as engine from "../../../game-server/src/games/blackjack/engine";
import { settleFinance } from "../../../game-server/src/games/blackjack/casino";
import { makeShoe } from "../../../game-server/src/games/blackjack/hand";
import type {
  BlackjackPlayer,
  BlackjackTable,
  BlackjackBetHand,
  BlackjackSession,
  BlackjackSettlement,
} from "../../../game-server/src/games/blackjack/types";
import {
  applyBlackjackDecision,
  buildBlackjackCandidates,
  buildBlackjackPrepayItems,
  blackjackItemsNeedPrepay,
  canForceBlackjackHumanLose,
  computeBlackjackHumanScore,
  dealerHolePublic,
  ensureBlackjackDealControllable,
  ensureBlackjackReservedOrForceLose,
  evaluateBlackjackShowdown,
  findBlackjackDealerPlan,
  isPrepayBusinessValidationReject,
  selectBlackjackControl,
  type BlackjackControlPayload,
} from "../../../game-server/src/core/control/seat/blackjack-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";
import type { CasinoSideStake } from "../../../game-server/src/games/blackjack/types";

const rules = roomRules({ ante: 100, carry_min: 1000, play_mode: 0 });

function handOf(cards: number[], betAmount = 100): BlackjackBetHand {
  return {
    handIndex: 0,
    cards: cards.slice(),
    betAmount,
    splitHand: false,
    doubled: false,
    stood: true,
    score: 0,
  };
}

function player(
  uid: number,
  pos: number,
  cards: number[],
  opts: Partial<BlackjackPlayer> & { bot?: boolean; bet?: number; point?: number } = {},
): BlackjackPlayer {
  const bet = opts.bet ?? 100;
  const point = opts.point ?? 5000;
  const member = {
    uid,
    pos,
    point: point - bet,
    name: `p${uid}`,
    bot: opts.bot,
    state: 4,
    totalBet: bet,
  };
  return {
    uid,
    pos,
    bot: opts.bot,
    member,
    name: member.name,
    actionOrder: pos,
    openingPoint: point,
    currentHandIndex: 0,
    mainBet: bet,
    insuranceOperated: true,
    insuranceAmount: 0,
    insuranceProfit: 0,
    actAt: 0,
    ...opts,
    hole: cards.slice(),
    hands: [handOf(cards, bet)],
  };
}

/**
 * Human 19 (K+9). Dealer upcard 10 + hole 2 = 12; natural hits 3,3 → 18.
 * Undealt shoe also holds face cards so control can swap hole to 10-value and win.
 */
function baseTable(): BlackjackTable {
  const dealerUp = 9; // 10
  const dealerHole = 1; // 2
  const humanCards = [12, 8]; // K + 9 = 19
  const reserved = new Set([dealerUp, dealerHole, ...humanCards, 2, 14, 10, 11, 23, 24, 25, 36]);
  const rest = [
    2,
    14, // values 3,3 → dealer natural path 12+3+3=18
    10,
    11,
    23,
    24,
    25,
    36, // ten-value alternates for hole swap
    ...makeShoe().filter((c) => !reserved.has(c)),
  ];
  const deck = [dealerUp, dealerHole, ...humanCards, ...rest];
  const human = player(71, 0, humanCards, { bot: false, bet: 100 });
  const robot = player(72, 1, [3, 15], { bot: true, bet: 100 });
  robot.hands[0]!.stood = true;

  return {
    roomId: 31001,
    roomType: 31,
    agentId: 7,
    ante: 100,
    carryMin: 1000,
    playMode: 0,
    roomRules: rules,
    phase: "playing",
    currentInning: 2,
    houseNetScore: 0,
    members: [human.member, robot.member],
    shoe: { cards: deck.slice(), cursor: 4, cutIndex: 262, color: 0 },
    cfg: {
      game_number: 92031,
      finance_level: 1,
      game_room_config_id: 3101,
      name: "blackjack-control-test",
    },
    hand: {
      rules,
      state: STATE.PLAYER,
      deadline: Date.now() + 5000,
      stateStart: Date.now(),
      newShoe: true,
      deck: deck.slice(),
      cursor: 4,
      dealtIndices: [0, 1, 2, 3],
      dealer: [dealerUp, dealerHole],
      players: [human, robot],
      turn: 0,
      settled: false,
      actionList: [],
      viewers: new Set([71]),
    },
  };
}

test("control finds dealer plan that lowers human score before hole is public", () => {
  const table = baseTable();
  assert.equal(dealerHolePublic(table), false);
  const natural = evaluateBlackjackShowdown(table);
  assert.ok(natural.humanScore > 0, `expected human winning naturally, got ${natural.humanScore}`);

  const humanCardsBefore = table.hand!.players.find((p) => p.uid === 71)!.hands[0]!.cards.slice();
  const plan = findBlackjackDealerPlan(table);
  assert.ok(plan, "expected a lose plan against standing 19");
  const candidates = buildBlackjackCandidates(table);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose");

  const lose = candidates.find((c) => c.id === "lose")!;
  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: lose.payout,
    decisionId: "d-bj-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: lose,
  };
  assert.equal(applyBlackjackDecision(table, decision), true);
  assert.equal(table.hand!.dealer[1], (lose.payload as BlackjackControlPayload).plan!.hole);
  const after = computeBlackjackHumanScore(table);
  assert.ok(after <= 0, `finance lose should make human score <= 0, got ${after}`);
  assert.deepEqual(
    table.hand!.players.find((p) => p.uid === 71)!.hands[0]!.cards,
    humanCardsBefore,
  );
});

test("after DEALER reveal only natural candidate; no lottery skip path returns null", async () => {
  const revealed = baseTable();
  revealed.hand!.state = STATE.DEALER;
  assert.equal(dealerHolePublic(revealed), true);
  assert.deepEqual(
    buildBlackjackCandidates(revealed).map((c) => c.id),
    ["natural"],
  );

  const noRoute = baseTable();
  delete noRoute.cfg!.finance_level;
  assert.equal(
    await selectBlackjackControl(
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
      noRoute,
    ),
    null,
  );
});

test("enter DEALER awaits prepay before hole broadcast", async () => {
  const table = baseTable();
  table.hand!.players.forEach((p) => {
    p.hands.forEach((h) => {
      h.stood = true;
    });
  });
  table.hand!.turn = table.hand!.players.length;
  table.hand!.state = STATE.CHECK;
  table.hand!.deadline = Date.now() - 1;

  const order: string[] = [];
  let resolvePrepay!: (value: unknown) => void;
  const prepayGate = new Promise((resolve) => {
    resolvePrepay = resolve;
  });
  let holeBroadcast = false;

  const io = {
    env: "dev",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-bj-round", gameId: 92031, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectBlackjackControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery() {
        order.push("prepay");
        await prepayGate;
      },
    },
    broadcast(
      id: number,
      payload?: { actionList?: { actionType: number }[]; gameState?: number },
    ) {
      if (id === MSG.ACTION || id === MSG.STATE) {
        const actions = payload?.actionList || [];
        if (
          actions.some((a) => a.actionType === ACTION.DEALER_HOLE) ||
          payload?.gameState === STATE.DEALER
        ) {
          holeBroadcast = true;
          order.push("broadcast");
        }
      }
    },
    send() {},
    sendUser() {},
    forEachPlayer() {},
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
  };

  const task = engine.tick(io as never, table, Date.now());
  assert.ok(task && typeof (task as Promise<unknown>).then === "function");
  assert.ok(table.hand?.controlTask);
  assert.ok(table.hand!.state < STATE.DEALER);
  assert.equal(holeBroadcast, false);

  assert.equal(engine.tick(io as never, table, Date.now()), table.hand?.controlTask);

  resolvePrepay({});
  await task;
  assert.deepEqual(order.filter((x) => x === "prepay" || x === "broadcast" || x === "finance"), [
    "prepay",
    "broadcast",
  ]);
  assert.equal(table.hand!.state, STATE.DEALER);
  assert.equal(holeBroadcast, true);
});

function outcomeHash(value: unknown): string {
  const canonical = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
    const record = v as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`)
      .join(",")}}`;
  };
  return createHash("sha256").update(canonical(value)).digest("hex");
}

test("casino PrePay then settleFinance reuses seatReserveOutcome (no outcome changed)", async () => {
  const table = baseTable();
  table.playMode = 1;
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  const session: BlackjackSession = { userId: 71, bot: false, wallet: 5000 };
  human.member.casinoWalletSession = session;
  human.member.bot = false;

  const evaled = evaluateBlackjackShowdown(table);
  assert.ok(evaled.humanScore > 0, "fixture human must win for PrePay");

  let reservedHash = "";
  let settleOutcome: unknown;
  const io = {
    broadcast() {},
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "casino-bj-round", gameId: 92031, agent: 7, level: 1, symbol: "x" };
          },
        };
      },
      async awaitReserveLottery(
        _table: unknown,
        _round: unknown,
        _items: unknown,
        outcome: unknown,
      ) {
        reservedHash = outcomeHash(outcome);
      },
      credit(account: BlackjackSession, payout: number) {
        account.wallet = (account.wallet || 0) + payout;
        return { ok: true, balance: account.wallet };
      },
      bankerResult() {
        return { session, payout: 0, record: {} };
      },
      settleLottery(_table: unknown, _hand: unknown, _financial: unknown, outcome: unknown) {
        settleOutcome = outcome;
        const hash = outcomeHash(outcome);
        if (reservedHash && reservedHash !== hash) {
          throw new Error("Reserved game outcome changed");
        }
      },
    },
    sessionFor(uid: number) {
      return uid === 71 ? session : { userId: uid, bot: true };
    },
  };

  await ensureBlackjackReservedOrForceLose(io, table);
  const reserved = (table.hand as { seatReserveOutcome?: unknown } | null | undefined)
    ?.seatReserveOutcome as { kind?: string } | undefined;
  assert.equal(reserved?.kind, "seat-prepay");
  assert.ok(reservedHash, "PrePay must lock an outcomeHash");

  const bet = human.hands.reduce((n, h) => n + h.betAmount, 0) + (human.insuranceAmount || 0);
  const score = evaled.scores.get(71) || 0;
  const payout = bet + score;
  human.member.point = payout;
  const results = [
    {
      uid: 71,
      pos: human.pos,
      score,
      gameScore: score,
      xiaZhuData: bet,
    },
  ] as BlackjackSettlement[];

  assert.doesNotThrow(() => settleFinance(io as never, table, results, []));
  assert.deepEqual(settleOutcome, reserved);
});

test("casino PrePay items cover side-wager accounts before RPC", () => {
  const table = baseTable();
  table.playMode = 1;
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  const mainSession: BlackjackSession = { userId: 71, bot: false, wallet: 5000 };
  const sideSession: BlackjackSession = { userId: 88, bot: false, wallet: 3000 };
  human.member.casinoWalletSession = mainSession;
  const stake: CasinoSideStake = { ante: 50, pair: 100, notPair: 0 };
  table.hand!.sideWagers = new Map([
    [88, { session: sideSession, seats: new Map([[human, stake]]) }],
  ]);

  const items = buildBlackjackPrepayItems(table, {
    broadcast() {},
    sessionFor(uid: number) {
      if (uid === 71) return mainSession;
      if (uid === 88) return sideSession;
      return { userId: uid, bot: true };
    },
  });
  const uids = items.map((item) => Number(item.session.userId)).sort((a, b) => a - b);
  assert.deepEqual(uids, [71, 88]);
  assert.ok(
    items.every((item) => Number.isSafeInteger(item.payout) && item.payout >= 0),
    "side/main payouts must be non-negative integers",
  );
});

test("casino PrePay items include registered banker accounts", () => {
  const table = baseTable();
  table.playMode = 1;
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  const mainSession: BlackjackSession = { userId: 71, bot: false, wallet: 5000 };
  const bankerSession: BlackjackSession = {
    userId: 42,
    bot: false,
    wallet: 100000,
  };
  human.member.casinoWalletSession = mainSession;
  table.hand!.bankers = [
    {
      uid: 42,
      bankerType: 1,
      cap: 10000,
      proportion: 100,
      score: 0,
      denominator: 10000,
      entry: {
        uid: 42,
        name: "banker",
        icon: "1",
        session: bankerSession,
        bankerType: 1,
        amount: 20000,
        maxWinLoseAmount: 10000,
        bankerCount: 10,
        totalBankerCount: 0,
        totalWinLoseAmount: 0,
        onBanker: true,
        proportion: 100,
        order: 1,
      },
    },
  ];

  const bankerItems: { uid: number; netScore?: number }[] = [];
  const items = buildBlackjackPrepayItems(table, {
    broadcast() {},
    wallet: {
      bankerResult(
        _table: unknown,
        value: { session: BlackjackSession; score: number; cap: number },
        apply: boolean,
      ) {
        assert.equal(apply, false);
        bankerItems.push({ uid: Number(value.session.userId), netScore: value.score });
        return {
          session: value.session,
          payout: Math.abs(value.score) + value.score,
          netScore: value.score,
          carry: { token: "t", tableKey: "k", revision: 1 },
          record: { banker: true, score: value.score, cap: value.cap },
        };
      },
    },
    sessionFor(uid: number) {
      return uid === 71 ? mainSession : { userId: uid, bot: true };
    },
  });
  const uids = items.map((item) => Number(item.session.userId)).sort((a, b) => a - b);
  assert.deepEqual(uids, [42, 71]);
  assert.equal(bankerItems.length, 1);
  assert.equal(bankerItems[0]!.uid, 42);
  assert.ok(items.some((item) => item.netScore !== undefined && Number(item.session.userId) === 42));
});

test("PrePay coverage validation failure does not rewrite dealer to lose", async () => {
  const table = baseTable();
  table.playMode = 1;
  const holeBefore = table.hand!.dealer[1];
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  const session: BlackjackSession = { userId: 71, bot: false, wallet: 5000 };
  human.member.casinoWalletSession = session;
  const evaled = evaluateBlackjackShowdown(table);
  assert.ok(evaled.humanScore > 0, "fixture human must win");

  const errors: unknown[] = [];
  await assert.rejects(
    () =>
      ensureBlackjackReservedOrForceLose(
        {
          broadcast() {},
          wallet: {
            lotteryFor() {
              return {
                identity() {
                  return {
                    roundId: "casino-bj-valid",
                    gameId: 92031,
                    agent: 7,
                    level: 1,
                    symbol: "x",
                  };
                },
              };
            },
            async awaitReserveLottery() {
              throw Object.assign(
                new Error("Settlement must cover every active account exactly once"),
                { code: "FINANCE_REJECTED" },
              );
            },
          },
          log: {
            error(...args: unknown[]) {
              errors.push(args[0]);
            },
          },
          sessionFor(uid: number) {
            return uid === 71 ? session : { userId: uid, bot: true };
          },
        },
        table,
      ),
    /Settlement must cover every active account/,
  );
  assert.equal(table.hand!.dealer[1], holeBefore);
  assert.ok(evaled.humanScore > 0);
  assert.equal(computeBlackjackHumanScore(table), evaled.humanScore);
  assert.ok(
    errors.some((msg) => typeof msg === "string" && msg.includes("not forcing lose")),
  );
});

test("isPrepayBusinessValidationReject treats BET_MISMATCH as non-forceLose", () => {
  assert.equal(
    isPrepayBusinessValidationReject(
      Object.assign(new Error("BET_MISMATCH"), { code: "FINANCE_REJECTED" }),
    ),
    true,
  );
  assert.equal(
    isPrepayBusinessValidationReject(
      Object.assign(new Error("Financial business request rejected"), {
        code: "PARAMS_INVALID",
        reason: "INVALID_REQUEST",
      }),
    ),
    true,
  );
  assert.equal(
    isPrepayBusinessValidationReject(
      Object.assign(new Error("INSUFFICIENT_POOL"), { code: "FINANCE_REJECTED" }),
    ),
    false,
  );
  assert.equal(
    isPrepayBusinessValidationReject(
      Object.assign(new Error("deadline after commit"), { code: 4, uncertain: true }),
    ),
    false,
  );
});

test("mock PrePay BET_MISMATCH keeps natural winning cards", async () => {
  const table = baseTable();
  table.playMode = 1;
  const holeBefore = table.hand!.dealer[1];
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  const session: BlackjackSession = { userId: 71, bot: false, wallet: 5000 };
  human.member.casinoWalletSession = session;
  const evaled = evaluateBlackjackShowdown(table);
  assert.ok(evaled.humanScore > 0, "fixture human must win");

  const errors: unknown[] = [];
  await assert.rejects(
    () =>
      ensureBlackjackReservedOrForceLose(
        {
          broadcast() {},
          wallet: {
            lotteryFor() {
              return {
                identity() {
                  return {
                    roundId: "casino-bj-mismatch",
                    gameId: 92031,
                    agent: 7,
                    level: 1,
                    symbol: "x",
                  };
                },
              };
            },
            async awaitReserveLottery() {
              // round-finance check() uses fail(response.reason) → message=BET_MISMATCH
              throw Object.assign(new Error("BET_MISMATCH"), { code: "FINANCE_REJECTED" });
            },
          },
          log: {
            error(...args: unknown[]) {
              errors.push(args[0]);
            },
          },
          sessionFor(uid: number) {
            return uid === 71 ? session : { userId: uid, bot: true };
          },
        },
        table,
      ),
    /BET_MISMATCH/,
  );
  assert.equal(table.hand!.dealer[1], holeBefore);
  assert.equal(computeBlackjackHumanScore(table), evaled.humanScore);
  assert.ok(evaled.humanScore > 0);
  assert.ok(
    errors.some((msg) => typeof msg === "string" && msg.includes("not forcing lose")),
  );
});

test("casino main lose with winning side pair still PrePays", async () => {
  const table = baseTable();
  table.playMode = 1;
  // Dealer 10+9=19; human pair of 9s (8,21)=18 → main loses; pair side wins.
  table.hand!.dealer = [9, 8];
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  human.hole = [8, 21];
  human.hands = [handOf([8, 21], 100)];
  const mainSession: BlackjackSession = { userId: 71, bot: false, wallet: 5000 };
  const sideSession: BlackjackSession = { userId: 88, bot: false, wallet: 3000 };
  human.member.casinoWalletSession = mainSession;
  const stake: CasinoSideStake = { ante: 0, pair: 100, notPair: 0 };
  table.hand!.sideWagers = new Map([
    [88, { session: sideSession, seats: new Map([[human, stake]]) }],
  ]);

  const evaled = evaluateBlackjackShowdown(table);
  assert.ok(evaled.humanScore < 0, `main must lose, got ${evaled.humanScore}`);
  const items = buildBlackjackPrepayItems(table, {
    broadcast() {},
    sessionFor(uid: number) {
      if (uid === 71) return mainSession;
      if (uid === 88) return sideSession;
      return { userId: uid, bot: true };
    },
  });
  assert.equal(blackjackItemsNeedPrepay(items), true);
  assert.ok(
    items.some((item) => Number(item.session.userId) === 88 && item.payout > 0),
    "side pair payout must be positive",
  );

  let reserves = 0;
  await ensureBlackjackReservedOrForceLose(
    {
      broadcast() {},
      wallet: {
        lotteryFor() {
          return {
            identity() {
              return {
                roundId: "casino-bj-side-win",
                gameId: 92031,
                agent: 7,
                level: 1,
                symbol: "x",
              };
            },
          };
        },
        async awaitReserveLottery() {
          reserves += 1;
        },
      },
      sessionFor(uid: number) {
        if (uid === 71) return mainSession;
        if (uid === 88) return sideSession;
        return { userId: uid, bot: true };
      },
    },
    table,
  );
  assert.equal(reserves, 1, "side-win liability must still PrePay before reveal");
  assert.ok(evaled.humanScore < 0);
  assert.equal(computeBlackjackHumanScore(table), evaled.humanScore);
});

test("camp computeBlackjackHumanScore sums all human seats", () => {
  const table = baseTable();
  const hand = table.hand!;
  const first = computeBlackjackHumanScore(table);
  // Clone a second human with the same standing hand shape.
  const human2 = {
    ...hand.players[0]!,
    uid: 73,
    pos: 2,
    bot: false,
    hands: hand.players[0]!.hands.map((h) => ({
      ...h,
      cards: h.cards.slice(),
    })),
  };
  hand.players.push(human2 as never);
  const camp = computeBlackjackHumanScore(table);
  assert.equal(camp, first * 2);
});

test("canForceBlackjackHumanLose is true when a dealer plan can zero human net", () => {
  const table = baseTable();
  assert.ok(computeBlackjackHumanScore(table) > 0);
  assert.equal(canForceBlackjackHumanLose(table), true);
});

test("ensureBlackjackDealControllable skips redeal when already controllable", () => {
  const table = baseTable();
  let redeals = 0;
  ensureBlackjackDealControllable(
    { log: { warn() {} } } as never,
    table,
    () => {
      redeals += 1;
    },
    5,
  );
  assert.equal(redeals, 0);
});
