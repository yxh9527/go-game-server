import test from "node:test";
import assert from "node:assert/strict";
import { evaluate3, compareWithSuit } from "../../../game-server/src/games/zjh/hand";
import { ZJH_PUSH } from "../../../game-server/src/games/zjh/messages";
import * as engine from "../../../game-server/src/games/zjh/engine";
import type { ZjhPlayer, ZjhTable } from "../../../game-server/src/games/zjh/types";
import {
  applyZjhDecision,
  buildZjhCandidates,
  evaluateZjhShowdown,
  findStrongerRobotUpgrade,
  selectZjhControl,
  type ZjhControlPayload,
} from "../../../game-server/src/core/control/seat/zjh-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";

function player(
  uid: number,
  pos: number,
  hole: number[],
  opts: Partial<ZjhPlayer> & { bot?: boolean } = {},
): ZjhPlayer {
  return {
    uid,
    pos,
    point: 900,
    bot: opts.bot,
    dealer: pos === 0,
    folded: false,
    looked: false,
    hole: hole.slice(),
    streetBet: 100,
    totalBet: 100,
    lastOperation: 1,
    openingPoint: 1000,
    selectedShow: [],
    followAlways: false,
    preFold: false,
    blindBet: 100,
    seenBet: 0,
    publicCards: false,
    ...opts,
  };
}

function baseTable(humanHole: number[], robotHole: number[], extraRobots: ZjhPlayer[] = []): ZjhTable {
  const human = player(71, 0, humanHole);
  const robot = player(72, 1, robotHole, { bot: true });
  const participants = [human, robot, ...extraRobots];
  return {
    roomId: 25001,
    roomType: 25,
    agentId: 7,
    ante: 100,
    carryMin: 1000,
    playMode: 3,
    maxRounds: 8,
    betTime: 11,
    forceShowCard: false,
    phase: "playing",
    roomState: 2,
    currentInning: 3,
    dealerPos: 0,
    members: participants,
    cfg: {
      game_number: 92025,
      finance_level: 1,
      game_room_config_id: 2501,
      name: "zjh-control-test",
    },
    hand: {
      participants,
      statsPlayers: participants,
      deck: Array.from({ length: 52 }, (_, i) => i),
      deckPos: participants.length * 3,
      pot: participants.reduce((sum, p) => sum + p.totalBet, 0),
      currentBet: 100,
      round: 2,
      actorUid: human.uid,
      acted: new Set(participants.map((p) => p.uid)),
      bankerId: human.uid,
      firstUid: human.uid,
      events: [],
      viewers: new Set(participants.map((p) => p.uid)),
    },
  };
}

// Pair of aces (human) vs offsuit high-6 (robot). Remaining deck still has baozi.
const HUMAN_PAIR_ACES = [0, 13, 11]; // A♦ A♣ K♦
const ROBOT_HIGH_SIX = [1, 16, 31]; // 2♦ 4♣ 6♥

test("zjh upgrade finds stronger robot cards when human would win", () => {
  const table = baseTable(HUMAN_PAIR_ACES, ROBOT_HIGH_SIX);
  const human = table.hand!.participants![0]!;
  assert.ok(compareWithSuit(evaluate3(human.hole), evaluate3(ROBOT_HIGH_SIX)) > 0);
  const natural = evaluateZjhShowdown(table);
  assert.equal(natural.ranked[0]!.member.uid, human.uid);
  assert.ok(natural.liability.payoutScore > 0);

  const upgrade = findStrongerRobotUpgrade(table, human);
  assert.ok(upgrade);
  assert.equal(upgrade!.robotUid, 72);
  assert.equal(upgrade!.hole.length, 3);
  assert.ok(compareWithSuit(evaluate3(upgrade!.hole), evaluate3(human.hole)) > 0);
});

test("finance lose candidate applied so human is no longer best hand", () => {
  const table = baseTable(HUMAN_PAIR_ACES, ROBOT_HIGH_SIX);
  const candidates = buildZjhCandidates(table);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose");
  const lose = candidates.find((c) => c.id === "lose")!;
  assert.ok(Number(lose.payout) < Number(candidates[0]!.payout));

  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: lose.payout,
    decisionId: "d-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: lose,
  };
  assert.equal(applyZjhDecision(table, decision), true);
  const after = evaluateZjhShowdown(table);
  assert.notEqual(after.ranked[0]!.member.uid, 71);
  assert.equal(after.liability.payoutScore, 0);
  const payload = lose.payload as ZjhControlPayload;
  assert.deepEqual(table.hand!.participants!.find((p) => p.uid === 72)!.hole, payload.upgrade!.hole);
});

test("no robot or no stronger hand yields only natural", () => {
  const onlyHuman = baseTable(HUMAN_PAIR_ACES, ROBOT_HIGH_SIX);
  onlyHuman.hand!.participants = [onlyHuman.hand!.participants![0]!];
  onlyHuman.hand!.statsPlayers = onlyHuman.hand!.participants;
  onlyHuman.hand!.pot = 100;
  assert.deepEqual(
    buildZjhCandidates(onlyHuman).map((c) => c.id),
    ["natural"],
  );

  // Ace baozi cannot be beaten from remaining cards.
  const unbeatable = baseTable([0, 13, 26], ROBOT_HIGH_SIX);
  assert.equal(findStrongerRobotUpgrade(unbeatable), null);
  assert.deepEqual(
    buildZjhCandidates(unbeatable).map((c) => c.id),
    ["natural"],
  );

  // Public robot cards are not eligible for upgrade.
  const revealed = baseTable(HUMAN_PAIR_ACES, ROBOT_HIGH_SIX);
  revealed.hand!.participants![1]!.publicCards = true;
  assert.equal(findStrongerRobotUpgrade(revealed), null);
});

test("settle with lottery + human win awaits finance before INNING_RESULT", async () => {
  const table = baseTable(HUMAN_PAIR_ACES, ROBOT_HIGH_SIX);
  const order: string[] = [];
  let resolveFinance!: (value: unknown) => void;
  const financeGate = new Promise((resolve) => {
    resolveFinance = resolve;
  });

  const io = {
    env: "dev",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-zjh-round", gameId: 92025, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision(request: {
            candidates: { id: string; mode: string; payout: string }[];
          }) {
            order.push("finance");
            await financeGate;
            const lose = request.candidates.find((c) => c.id === "lose")!;
            return {
              code: 0,
              mode: lose.mode,
              selectedCandidateId: lose.id,
              maxPayout: lose.payout,
              decisionId: "decision-zjh-lose",
              reason: "POOL_TIGHT_FALLBACK_LOSE",
            };
          },
        };
      },
    },
    broadcast(id: number) {
      if (id === ZJH_PUSH.INNING_RESULT) order.push("broadcast");
    },
    sendUser() {},
    send() {},
    forEachPlayer() {},
    sessionFor(uid: number) {
      return { userId: uid, bot: uid !== 71, currency: "CNY" };
    },
  };

  const task = engine.settle(io as never, table);
  assert.ok(task && typeof (task as Promise<void>).then === "function");
  assert.ok(table.hand?.controlTask);
  assert.equal(table.hand?.settled, undefined);
  assert.ok(!order.includes("broadcast"));

  // Re-entry while controlling must reuse the same task.
  assert.equal(engine.settle(io as never, table), table.hand?.controlTask);
  assert.equal(engine.tickPlaying(io as never, table), table.hand?.controlTask);

  resolveFinance({});
  await task;
  assert.deepEqual(order.slice(0, 2), ["finance", "broadcast"]);
  assert.equal(table.hand, null);
  const human = table.members.find((m) => m.uid === 71)!;
  const robot = table.members.find((m) => m.uid === 72)!;
  assert.ok(human.point < human.openingPoint!);
  assert.ok(robot.point > robot.openingPoint!);
});

test("selectZjhControl returns null without lottery route", async () => {
  const table = baseTable(HUMAN_PAIR_ACES, ROBOT_HIGH_SIX);
  delete table.cfg!.finance_level;
  const decision = await selectZjhControl(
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
