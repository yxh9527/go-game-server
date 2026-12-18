import test from "node:test";
import assert from "node:assert/strict";
import { roomRules } from "../../../game-server/src/games/blackjack/config";
import { STATE, PUSH as MSG, ACTION } from "../../../game-server/src/games/blackjack/messages";
import * as engine from "../../../game-server/src/games/blackjack/engine";
import { makeShoe } from "../../../game-server/src/games/blackjack/hand";
import type {
  BlackjackPlayer,
  BlackjackTable,
  BlackjackBetHand,
} from "../../../game-server/src/games/blackjack/types";
import {
  applyBlackjackDecision,
  buildBlackjackCandidates,
  computeBlackjackHumanScore,
  dealerHolePublic,
  evaluateBlackjackShowdown,
  findBlackjackDealerPlan,
  selectBlackjackControl,
  type BlackjackControlPayload,
} from "../../../game-server/src/core/control/seat/blackjack-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";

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
    hole: cards.slice(),
    hands: [handOf(cards, bet)],
    currentHandIndex: 0,
    mainBet: bet,
    insuranceOperated: true,
    insuranceAmount: 0,
    insuranceProfit: 0,
    actAt: 0,
    ...opts,
    hands: [handOf(cards, bet)],
    hole: cards.slice(),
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

test("enter DEALER awaits finance before hole broadcast", async () => {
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
  let resolveFinance!: (value: unknown) => void;
  const financeGate = new Promise((resolve) => {
    resolveFinance = resolve;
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
          async getPoolControlDecision(request: {
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            order.push("finance");
            await financeGate;
            const lose = request.candidates.find((c) => c.id === "lose");
            const chosen = lose || request.candidates[0]!;
            return {
              code: 0,
              mode: chosen.mode,
              selectedCandidateId: chosen.id,
              maxPayout: chosen.payout,
              decisionId: "decision-bj-lose",
              reason: lose ? "POOL_TIGHT_FALLBACK_LOSE" : "NATURAL",
            };
          },
        };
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

  resolveFinance({});
  await task;
  assert.ok(order.includes("finance"));
  assert.ok(order.includes("broadcast"));
  assert.ok(order.indexOf("finance") < order.indexOf("broadcast"));
  assert.equal(table.hand!.state, STATE.DEALER);
  assert.equal(holeBroadcast, true);
});
