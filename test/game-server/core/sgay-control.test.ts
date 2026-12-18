import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, compareHands } from "../../../game-server/src/games/sgay/hand";
import { roomRules } from "../../../game-server/src/games/sgay/config";
import { PUSH as MSG } from "../../../game-server/src/games/sgay/messages";
import * as engine from "../../../game-server/src/games/sgay/engine";
import type { SgayPlayer, SgayTable } from "../../../game-server/src/games/sgay/types";
import {
  applySgayDecision,
  buildSgayCandidates,
  computeSgayPayouts,
  evaluateSgayShowdown,
  findSgayRobotUpgrade,
  selectSgayControl,
  type SgayControlPayload,
} from "../../../game-server/src/core/control/seat/sgay-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";

const rules = roomRules({ ante: 500, tax_percent: 500, carry_min: 5000 });

function player(
  uid: number,
  pos: number,
  hole: number[],
  opts: Partial<SgayPlayer> & { bot?: boolean; point?: number; bet?: number | null } = {},
): SgayPlayer {
  const point = opts.point ?? 5000;
  const bet = opts.bet === undefined ? 500 : opts.bet;
  const member = {
    uid,
    pos,
    point: point - (bet ?? 0),
    name: `p${uid}`,
    bot: opts.bot,
    state: 3,
    totalBet: bet ?? 0,
    lastOperation: bet === null ? 0 : 1,
  };
  const { point: _point, bet: _bet, ...playerOpts } = opts;
  return {
    uid,
    pos,
    name: member.name,
    bot: opts.bot,
    member,
    openingPoint: point,
    hole: hole.slice(),
    result: evaluate(hole),
    bet,
    shown: opts.shown ?? false,
    actionAt: 0,
    showAt: 0,
    ...playerOpts,
    hole: hole.slice(),
    result: evaluate(hole),
    bet,
  };
}

// Three faces (cardTypeId 31) beats weak high-card; remaining deck still has triples.
const HUMAN_THREE_FACES = [10, 24, 38]; // J♦ Q♣ K♥
const ROBOT_WEAK = [0, 1, 14]; // A♦ 2♦ 2♣ — low points, 0 faces
const ROBOT_TRIPLE_THREES = [2, 15, 28]; // 3♦ 3♣ 3♥ — cardTypeId 33

function baseTable(
  humanHole: number[],
  robotHole: number[],
  opts: { robotShown?: boolean; extraRobots?: SgayPlayer[] } = {},
): SgayTable {
  const human = player(71, 0, humanHole, { bot: false });
  const robot = player(72, 1, robotHole, {
    bot: true,
    shown: opts.robotShown ?? false,
  });
  const players = [human, robot, ...(opts.extraRobots || [])];
  return {
    roomId: 32001,
    roomType: 32,
    agentId: 7,
    ante: 500,
    roomRules: rules,
    phase: "playing",
    currentInning: 3,
    members: players.map((p) => p.member),
    cfg: {
      game_number: 92032,
      finance_level: 1,
      game_room_config_id: 3201,
      name: "sgay-control-test",
    },
    hand: {
      rules,
      behaviorVersion: 1,
      stage: "show",
      stageStartedAt: Date.now() - 3000,
      deck: Array.from({ length: 52 }, (_, i) => i),
      pot: players.reduce((sum, p) => sum + (p.bet || 0), 0),
      deadline: Date.now() + 5000,
      earliest: Date.now() - 1000,
      players,
      events: [],
      viewers: new Set(players.map((p) => p.uid)),
    },
  };
}

test("sgay upgrade finds stronger unshown bot cards when human would win", () => {
  const table = baseTable(HUMAN_THREE_FACES, ROBOT_WEAK);
  const human = table.hand!.players[0]!;
  const robot = table.hand!.players[1]!;
  assert.ok(compareHands(human.result, robot.result) > 0);
  const natural = evaluateSgayShowdown(table);
  assert.ok((natural.scores.get(human.uid) || 0) > 0);
  assert.ok(natural.liability.payoutScore > natural.liability.betScore);

  const upgrade = findSgayRobotUpgrade(table);
  assert.ok(upgrade);
  assert.equal(upgrade!.robotUid, robot.uid);
  assert.equal(upgrade!.hole.length, 3);
  assert.ok(compareHands(evaluate(upgrade!.hole), human.result) > 0);
});

test("finance lose candidate applied so human is no longer strongest / score <= 0", () => {
  const table = baseTable(HUMAN_THREE_FACES, ROBOT_WEAK);
  const candidates = buildSgayCandidates(table);
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose");
  const lose = candidates.find((c) => c.id === "lose")!;
  assert.ok(Number(lose.payout) <= Number(candidates[0]!.payout));

  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: lose.payout,
    decisionId: "d-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: lose,
  };
  assert.equal(applySgayDecision(table, decision), true);
  const after = computeSgayPayouts(table);
  const humanScore = after.get(71) || 0;
  const robot = table.hand!.players.find((p) => p.uid === 72)!;
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  assert.ok(humanScore <= 0 || compareHands(robot.result, human.result) > 0);
  const payload = lose.payload as SgayControlPayload;
  assert.deepEqual(robot.hole, payload.upgrade!.hole);
  assert.deepEqual(human.hole, HUMAN_THREE_FACES);
});

test("shown bots cannot be upgraded; only natural candidate", () => {
  const shown = baseTable(HUMAN_THREE_FACES, ROBOT_WEAK, { robotShown: true });
  assert.equal(findSgayRobotUpgrade(shown), null);
  assert.deepEqual(
    buildSgayCandidates(shown).map((c) => c.id),
    ["natural"],
  );

  const humanLosing = baseTable(ROBOT_WEAK, ROBOT_TRIPLE_THREES);
  assert.ok((computeSgayPayouts(humanLosing).get(71) || 0) <= 0);
  assert.deepEqual(
    buildSgayCandidates(humanLosing).map((c) => c.id),
    ["natural"],
  );
});

test("settle with lottery + human win awaits finance before SETTLE", async () => {
  const table = baseTable(HUMAN_THREE_FACES, ROBOT_WEAK);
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
            return { roundId: "gg-sgay-round", gameId: 92032, agent: 7, level: 1, symbol: "x" };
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
              decisionId: "decision-sgay-lose",
              reason: "POOL_TIGHT_FALLBACK_LOSE",
            };
          },
        };
      },
    },
    broadcast(id: number) {
      if (id === MSG.SETTLE) order.push("broadcast");
    },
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

  assert.equal(engine.settle(io as never, table), table.hand?.controlTask);
  assert.equal(engine.tick(io as never, table, Date.now()), table.hand?.controlTask);

  resolveFinance({});
  await task;
  assert.deepEqual(order.slice(0, 2), ["finance", "broadcast"]);
  assert.equal(table.hand, null);
  const human = table.members.find((m) => m.uid === 71)!;
  const robot = table.members.find((m) => m.uid === 72)!;
  assert.ok(human.point <= 5000);
  assert.ok(robot.point >= 5000);
});

test("selectSgayControl returns null without lottery route", async () => {
  const table = baseTable(HUMAN_THREE_FACES, ROBOT_WEAK);
  delete table.cfg!.finance_level;
  const decision = await selectSgayControl(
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
