import test from "node:test";
import assert from "node:assert/strict";
import { compareRank, evaluate7 } from "../../../game-server/src/games/holdem/cards";
import { PUSH } from "../../../game-server/src/messages";
import * as engine from "../../../game-server/src/games/holdem/engine";
import type {
  HoldemPlayer,
  HoldemTable,
  PlayingHoldemTable,
} from "../../../game-server/src/games/holdem/types";
import {
  applyHoldemLateWinDecision,
  buildHoldemLateWinCandidates,
  canForceHoldemHumanLose,
  ensureHoldemDealControllable,
  evaluateHoldemShowdown,
  findHoldemLosePlan,
  holdemHumanNetWin,
  selectHoldemLateWin,
  type HoldemLateWinPayload,
} from "../../../game-server/src/core/control/seat-late-win";
import type { ControlDecision } from "../../../game-server/src/core/control/types";
import { beginFairHand } from "../../../game-server/src/core/fair/fair-code";

function player(
  uid: number,
  pos: number,
  hole: number[],
  opts: Partial<HoldemPlayer> & { bot?: boolean; totalBet?: number } = {},
): HoldemPlayer {
  const totalBet = opts.totalBet ?? 100;
  return {
    uid,
    pos,
    point: 900,
    bot: opts.bot,
    streetBet: totalBet,
    openingPoint: 1000,
    lastOperation: 1,
    folded: false,
    allIn: true,
    ...opts,
    hole: hole.slice(),
    totalBet: opts.totalBet ?? totalBet,
  };
}

/**
 * Human AhAs. Robot 7c8c. Board 9d 2c 3h 4s 5d — remaining deck still has 9c9h
 * so control can upgrade the robot to trips and beat ace-high.
 */
function baseTable(
  board: number[] = [8, 14, 28, 42, 4],
  humanHole: number[] = [26, 39],
  robotHole: number[] = [19, 20],
): PlayingHoldemTable {
  const human = player(71, 0, humanHole, { bot: false, totalBet: 200 });
  const robot = player(72, 1, robotHole, { bot: true, totalBet: 200 });
  const participants = [human, robot];
  const used = new Set([...humanHole, ...robotHole, ...board]);
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !used.has(c));
  const deck = [...humanHole, ...robotHole, ...board, ...rest];
  return {
    gameId: "holdem-late-win",
    kind: "normal",
    roomId: 10101,
    roomType: 10,
    agentId: 7,
    ante: 0,
    smallBlind: 50,
    bigBlind: 100,
    initialBet: 100,
    aofBet: 0,
    carryMin: 1000,
    playMode: 0,
    roomClassification: 2,
    dealerPos: 0,
    phase: "playing",
    roomState: 2,
    currentInning: 3,
    startAt: 0,
    createdAt: 0,
    expiresAt: 0,
    members: participants,
    observers: [],
    cfg: {
      game_number: 92010,
      finance_level: 1,
      game_room_config_id: 1010,
      name: "holdem-late-win-test",
    },
    config: {
      id: "holdem",
      kind: "normal",
      roomTypes: [10],
      maxPeople: 9,
      betTime: 15,
    },
    hand: {
      startTime: Date.now(),
      deck,
      deckPos: deck.length,
      board: board.slice(),
      street: "BET_RIVER",
      pot: 400,
      currentBet: 200,
      minRaise: 100,
      actorUid: 0,
      lastRaiseUid: 71,
      acted: new Set([71, 72]),
      deadline: Date.now() + 10000,
      smallBlindId: 71,
      bigBlindId: 72,
      bankerId: 71,
      underTheGunUid: 71,
      replayActions: [],
      replayEvents: [],
      participants,
      statsPlayers: participants,
    },
  } as PlayingHoldemTable;
}

test("holdem lose plan upgrades robot hole when human would win", () => {
  const table = baseTable();
  const natural = evaluateHoldemShowdown(table);
  assert.equal(natural.ranked[0]!.member.uid, 71);
  assert.ok(natural.liability.payoutScore > natural.liability.betScore);

  const plan = findHoldemLosePlan(table);
  assert.ok(plan);
  assert.equal(plan!.kind, "hole");
  if (plan!.kind !== "hole") return;
  assert.equal(plan.robotUid, 72);

  const board = table.hand!.board;
  const humanRank = evaluate7([...table.hand!.participants![0]!.hole, ...board])!;
  const robotRank = evaluate7([...plan.hole, ...board])!;
  assert.ok(compareRank(robotRank, humanRank) >= 0);

  const candidates = buildHoldemLateWinCandidates(table);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose");
  const lose = candidates.find((c) => c.id === "lose")!;
  assert.ok(Number(lose.payout) < Number(candidates[0]!.payout));

  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: lose.payout,
    decisionId: "d-holdem-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: lose,
  };
  assert.equal(applyHoldemLateWinDecision(table, decision), true);
  const after = evaluateHoldemShowdown(table);
  assert.notEqual(after.ranked[0]!.member.uid, 71);
  assert.equal(after.liability.payoutScore, 0);
  const top = after.ranked[0]!.eval;
  assert.ok(
    after.ranked.some((row) => row.member.bot && compareRank(row.eval, top) === 0),
  );
  const payload = lose.payload as HoldemLateWinPayload;
  assert.deepEqual(
    table.hand!.participants!.find((p) => p.uid === 72)!.hole,
    (payload.plan as { hole: number[] }).hole,
  );
});

test("holdem lose plan tries every controllable robot and prefers robot top", () => {
  // Human AhAs wheel; two weak bots. Side pot: human+botA deep, botB short.
  const board = [8, 14, 28, 42, 4];
  const human = player(71, 0, [26, 39], { bot: false, totalBet: 300 });
  const botA = player(72, 1, [19, 20], { bot: true, totalBet: 300 });
  const botB = player(73, 2, [22, 23], { bot: true, totalBet: 100 });
  const participants = [human, botA, botB];
  const used = new Set([...human.hole, ...botA.hole, ...botB.hole, ...board]);
  const rest = Array.from({ length: 52 }, (_, i) => i).filter((c) => !used.has(c));
  const deck = [...human.hole, ...botA.hole, ...botB.hole, ...board, ...rest];
  const base = baseTable(board, human.hole, botA.hole);
  const table = {
    ...base,
    members: participants,
    hand: {
      ...base.hand!,
      deck,
      deckPos: deck.length,
      board: board.slice(),
      pot: 700,
      participants,
      statsPlayers: participants,
    },
  } as PlayingHoldemTable;

  const natural = evaluateHoldemShowdown(table);
  assert.ok(natural.liability.payoutScore > natural.liability.betScore);
  assert.equal(natural.ranked[0]!.member.uid, 71);

  const plan = findHoldemLosePlan(table);
  assert.ok(plan);
  assert.equal(plan!.kind, "hole");
  if (plan!.kind !== "hole") return;
  assert.ok([72, 73].includes(plan.robotUid));

  const overrides = new Map<number, readonly number[]>([[plan.robotUid, plan.hole]]);
  const after = evaluateHoldemShowdown(table, undefined, overrides);
  assert.equal(after.liability.payoutScore, 0);
  const top = after.ranked[0]!.eval;
  assert.ok(
    after.ranked.some((row) => row.member.bot && compareRank(row.eval, top) === 0),
  );
});

test("holdem uncontested pot does not forge an opponent", () => {
  const table = baseTable();
  const human = table.hand!.participants![0]!;
  table.hand!.participants = [human];
  table.hand!.statsPlayers = [human];
  table.members = [human];
  const candidates = buildHoldemLateWinCandidates(table);
  assert.deepEqual(
    candidates.map((c) => c.id),
    ["natural"],
  );
  assert.equal(findHoldemLosePlan(table), null);
});

test("settle awaits PrePay before SETTLE / INNING_RESULT; fail forces lose without retry", async () => {
  const table = baseTable();
  const order: string[] = [];
  let resolvePrepay!: (value?: unknown) => void;
  const prepayGate = new Promise((resolve) => {
    resolvePrepay = resolve;
  });
  let prepays = 0;

  const io = {
    env: "dev",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-holdem-round", gameId: 92010, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            throw new Error("selectHoldemLateWin must not run on PrePay settle path");
          },
        };
      },
      async awaitReserveLottery() {
        prepays += 1;
        order.push("prepay");
        await prepayGate;
        throw Object.assign(new Error("INSUFFICIENT_POOL"), {
          code: "INSUFFICIENT_POOL",
          reason: "INSUFFICIENT_POOL",
        });
      },
    },
    broadcast(id: number) {
      if (id === PUSH.BRNN_GAME_STATE_PUSH) order.push("settle-state");
      if (id === PUSH.DZPK_INNING_RESULT_PUSH) order.push("broadcast");
    },
    sendUser() {},
    send() {},
    forEachPlayer() {},
    log: { error() {} },
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
  };

  beginFairHand(io as never, table, table.hand!.participants!, 2, undefined, {
    persist: false,
  });
  const naturalRobotHole = table.hand!.participants!.find((p) => p.uid === 72)!.hole.slice();

  const task = engine.settle(io as never, table, table.hand!.participants!);
  assert.ok(task && typeof (task as Promise<void>).then === "function");
  assert.ok(table.hand?.controlTask);
  assert.ok(!order.includes("broadcast"));
  assert.ok(!order.includes("settle-state"));

  assert.equal(engine.settle(io as never, table, table.hand!.participants!), table.hand?.controlTask);
  assert.equal(engine.tickPlaying(io as never, table), table.hand?.controlTask);

  resolvePrepay();
  await task;
  assert.equal(prepays, 1, "natural win PrePay only once");
  assert.ok(order.indexOf("prepay") < order.indexOf("settle-state"));
  assert.ok(order.indexOf("settle-state") < order.indexOf("broadcast"));
  assert.equal(table.hand, null);
  const human = table.members.find((m) => m.uid === 71)!;
  const robot = table.members.find((m) => m.uid === 72)!;
  assert.ok(human.point <= human.openingPoint!);
  assert.ok(robot.point >= robot.openingPoint!);
  assert.notDeepEqual(robot.hole, naturalRobotHole, "forceLose must rewrite robot hole");
  const fair = table.fairCodes?.get(table.currentInning);
  assert.ok(fair, "final fair record must exist after settle");
  const playerIds = fair.playerIds;
  for (let i = 0; i < playerIds.length; i += 1) {
    const member = table.members.find((m) => m.uid === playerIds[i])!;
    const committed = [
      JSON.parse(fair.pokerList[i * 2]!.pokerInfo).index,
      JSON.parse(fair.pokerList[i * 2 + 1]!.pokerInfo).index,
    ];
    assert.deepEqual(
      committed,
      member.hole,
      `fairCodeDetail holes for uid ${member.uid} must equal final hole`,
    );
  }
});

test("selectHoldemLateWin returns null without lottery route", async () => {
  const table = baseTable() as HoldemTable;
  delete table.cfg!.finance_level;
  const decision = await selectHoldemLateWin(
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
  );
  assert.equal(decision, null);
});

test("camp humanNetWin sums all humans (not a single-seat gate)", () => {
  const table = baseTable();
  const hand = table.hand!;
  // Second human shares the pot race with a weaker holding.
  const human2 = player(73, 2, [1, 14], { bot: false, totalBet: 100 });
  hand.participants!.push(human2);
  table.members.push(human2);
  const evaled = evaluateHoldemShowdown(table);
  let bet = 0;
  let payout = 0;
  for (const p of hand.participants!.filter((x) => !x.bot)) {
    bet += p.totalBet;
    const award = evaled.payouts.get(p.uid) || 0;
    payout += award - Math.floor(Math.max(0, award - p.totalBet) / 20);
  }
  assert.equal(evaled.liability.betScore, bet);
  assert.equal(evaled.liability.payoutScore, payout);
  assert.equal(holdemHumanNetWin(table), payout - bet);
});

test("canForceHoldemHumanLose is true when a lose plan zeros human payout", () => {
  const table = baseTable();
  const natural = evaluateHoldemShowdown(table);
  assert.ok(natural.liability.payoutScore > natural.liability.betScore);
  assert.equal(canForceHoldemHumanLose(table), true);
});

test("ensureHoldemDealControllable skips reshuffle when already controllable", () => {
  const table = baseTable();
  // River already dealt: deal ensure only reshuffles when not controllable.
  // Mark as preflop empty board with live bots so ensure can run, then force controllable.
  const warnings: unknown[] = [];
  let rngCalls = 0;
  ensureHoldemDealControllable(
    { log: { warn: (...args: unknown[]) => warnings.push(args) } } as never,
    table,
    5,
    () => {
      rngCalls += 1;
      return 0;
    },
  );
  assert.equal(rngCalls, 0);
  assert.equal(warnings.length, 0);
});

test("ensureHoldemDealControllable never throws and respects time budget", () => {
  const table = baseTable();
  const hand = table.hand!;
  // Force a probe path that keeps failing controllability until budget hits.
  hand.board = [8, 14, 28, 42, 4];
  hand.deckPos = hand.deck.length;
  hand.street = "BET_RIVER";
  for (const p of hand.participants!.filter((m) => m.bot)) {
    p.selectedShowCards = p.hole.slice();
  }
  const warnings: unknown[][] = [];
  assert.doesNotThrow(() => {
    ensureHoldemDealControllable(
      { log: { warn: (...args: unknown[]) => warnings.push(args) } } as never,
      table,
      40,
      () => 0,
      0, // immediate budget → return without blocking DEAL_DI
    );
  });
});


