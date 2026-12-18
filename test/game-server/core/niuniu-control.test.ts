import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, compareHands } from "../../../game-server/src/games/niuniu/hand";
import { roomRules } from "../../../game-server/src/games/niuniu/config";
import { PUSH as MSG } from "../../../game-server/src/games/niuniu/messages";
import * as engine from "../../../game-server/src/games/niuniu/engine";
import type { NiuniuPlayer, NiuniuTable } from "../../../game-server/src/games/niuniu/types";
import {
  applyNiuniuDecision,
  buildNiuniuCandidates,
  computeNiuniuPayouts,
  evaluateNiuniuShowdown,
  findNiuniuRobotUpgrade,
  selectNiuniuControl,
  type NiuniuControlPayload,
} from "../../../game-server/src/core/control/seat/niuniu-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";

const rules = roomRules({ play_mode: 3, ante: 10, carry_min: 10000 });

function player(
  uid: number,
  pos: number,
  hole: number[],
  opts: Partial<NiuniuPlayer> & { bot?: boolean; point?: number } = {},
): NiuniuPlayer {
  const point = opts.point ?? 10000;
  const member = {
    uid,
    pos,
    point,
    name: `p${uid}`,
    bot: opts.bot,
    state: 4,
  };
  const { point: _point, ...playerOpts } = opts;
  return {
    uid,
    pos,
    name: member.name,
    bot: opts.bot,
    member,
    hole: hole.slice(),
    openingPoint: point,
    grab: opts.grab ?? null,
    bet: opts.bet ?? null,
    shown: opts.shown ?? false,
    combined: false,
    result: evaluate(hole, rules, -1),
    ...playerOpts,
    hole: hole.slice(),
    result: evaluate(hole, rules, -1),
  };
}

// Four aces beat almost everything short of straight flush / five small.
const HUMAN_FOUR_ACES = [0, 13, 26, 39, 12]; // A♦ A♣ A♥ A♠ K♦
const ROBOT_WEAK = [1, 14, 2, 15, 3]; // 2♦ 2♣ 3♦ 3♣ 4♦ — no niu

function baseTable(
  humanHole: number[],
  robotHole: number[],
  opts: { humanIsBanker?: boolean; robotShown?: boolean } = {},
): NiuniuTable {
  const human = player(71, 0, humanHole, {
    bot: false,
    grab: opts.humanIsBanker ? 2 : 0,
    bet: opts.humanIsBanker ? null : 5,
  });
  const robot = player(72, 1, robotHole, {
    bot: true,
    grab: opts.humanIsBanker ? 0 : 2,
    bet: opts.humanIsBanker ? 5 : null,
    shown: opts.robotShown ?? false,
  });
  const bankerUid = opts.humanIsBanker ? human.uid : robot.uid;
  const bankerMultiple = 2;
  return {
    roomId: 24001,
    roomType: 24,
    agentId: 7,
    ante: 10,
    playMode: 3,
    roomRules: rules,
    phase: "playing",
    currentInning: 3,
    members: [human.member, robot.member],
    cfg: {
      game_number: 92024,
      finance_level: 1,
      game_room_config_id: 2401,
      name: "niuniu-control-test",
    },
    hand: {
      rules,
      behaviorVersion: 1,
      stage: "show",
      deck: Array.from({ length: 52 }, (_, i) => i),
      laiZi: -1,
      players: [human, robot],
      bankerUid,
      bankerMultiple,
      pot: 0,
      viewers: new Set([human.uid, robot.uid]),
      deadline: Date.now() + 5000,
      earliest: Date.now() - 1000,
      botActAt: Date.now() + 5000,
    },
  };
}

test("niuniu upgrade finds stronger unshown banker cards when human xian would win", () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  const human = table.hand!.players[0]!;
  const robot = table.hand!.players[1]!;
  assert.equal(table.hand!.bankerUid, robot.uid);
  assert.ok(compareHands(human.result, robot.result) > 0);
  const natural = evaluateNiuniuShowdown(table);
  assert.ok((natural.scores.get(human.uid) || 0) > 0);
  assert.ok(natural.liability.payoutScore > natural.liability.betScore);

  const upgrade = findNiuniuRobotUpgrade(table);
  assert.ok(upgrade);
  assert.equal(upgrade!.robotUid, robot.uid);
  assert.equal(upgrade!.hole.length, 5);
  assert.ok(compareHands(evaluate(upgrade!.hole, rules, -1), human.result) > 0);
});

test("finance lose candidate applied so human xian score becomes <= 0", () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  const candidates = buildNiuniuCandidates(table);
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
  assert.equal(applyNiuniuDecision(table, decision), true);
  const after = computeNiuniuPayouts(table);
  assert.ok((after.get(71) || 0) <= 0);
  const payload = lose.payload as NiuniuControlPayload;
  assert.deepEqual(table.hand!.players.find((p) => p.uid === 72)!.hole, payload.upgrade!.hole);
});

test("shown banker cannot be upgraded; only natural candidate", () => {
  const shown = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK, { robotShown: true });
  assert.equal(findNiuniuRobotUpgrade(shown), null);
  assert.deepEqual(
    buildNiuniuCandidates(shown).map((c) => c.id),
    ["natural"],
  );

  const humanLosing = baseTable(ROBOT_WEAK, HUMAN_FOUR_ACES);
  // Robot banker has four aces; human xian is weak → human score <= 0 → natural only.
  assert.ok((computeNiuniuPayouts(humanLosing).get(71) || 0) <= 0);
  assert.deepEqual(
    buildNiuniuCandidates(humanLosing).map((c) => c.id),
    ["natural"],
  );
});

test("settle with lottery + human win awaits finance before SETTLE", async () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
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
            return { roundId: "gg-niuniu-round", gameId: 92024, agent: 7, level: 1, symbol: "x" };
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
              decisionId: "decision-niuniu-lose",
              reason: "POOL_TIGHT_FALLBACK_LOSE",
            };
          },
        };
      },
    },
    broadcast(id: number) {
      if (id === MSG.SETTLE) order.push("broadcast");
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

  assert.equal(engine.settle(io as never, table), table.hand?.controlTask);
  assert.equal(engine.tick(io as never, table, Date.now()), table.hand?.controlTask);

  resolveFinance({});
  await task;
  assert.deepEqual(order.slice(0, 2), ["finance", "broadcast"]);
  assert.equal(table.hand, null);
  const human = table.members.find((m) => m.uid === 71)!;
  const robot = table.members.find((m) => m.uid === 72)!;
  assert.ok(human.point <= 10000);
  assert.ok(robot.point >= 10000);
});

test("selectNiuniuControl returns null without lottery route", async () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  delete table.cfg!.finance_level;
  const decision = await selectNiuniuControl(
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
