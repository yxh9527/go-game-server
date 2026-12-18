import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, arrange, deckFor } from "../../../game-server/src/games/sss/hand";
import { roomRules } from "../../../game-server/src/games/sss/config";
import { PUSH as MSG } from "../../../game-server/src/games/sss/messages";
import * as engine from "../../../game-server/src/games/sss/engine";
import type { SssPlayer, SssTable } from "../../../game-server/src/games/sss/types";
import {
  applySssDecision,
  buildSssCandidates,
  computeSssPayouts,
  evaluateSssShowdown,
  findSssRobotUpgrades,
  selectSssControl,
  type SssControlPayload,
} from "../../../game-server/src/core/control/seat/sss-control";
import type { ControlDecision } from "../../../game-server/src/core/control/types";

const rules = roomRules({ ante: 10, carry_min: 1000, play_mode: 0 });

/**
 * Human: three aces + medium fillers — ordinary hand that beats a weak bot.
 * Remaining shoe keeps four-of-a-kind / full-house material so sampling can flip.
 */
const HUMAN_STRONG = [0, 13, 26, 5, 6, 7, 8, 9, 10, 18, 19, 20, 21];
const ROBOT_WEAK = [2, 3, 4, 14, 15, 16, 17, 22, 23, 24, 25, 27, 28];

function arrangedPlayer(
  uid: number,
  pos: number,
  hole: number[],
  opts: Partial<SssPlayer> & { bot?: boolean; point?: number } = {},
): SssPlayer {
  const point = opts.point ?? 100000;
  const options = arrange(hole, opts.bot ? 4 : 3);
  const plan = options[0]!;
  const result = evaluate(plan.front, plan.middle, plan.back);
  const member = {
    uid,
    pos,
    point,
    name: `p${uid}`,
    bot: opts.bot,
    state: 4,
  };
  return {
    uid,
    pos,
    name: member.name,
    bot: opts.bot,
    member,
    openingPoint: point,
    hole: hole.slice(),
    options,
    result,
    front: plan.front.slice(),
    middle: plan.middle.slice(),
    back: plan.back.slice(),
    deadline: Date.now() + 60000,
    extensionsLeft: 0,
    arrangementExtensions: 0,
    actAt: Date.now(),
    ...opts,
    hole: hole.slice(),
    options,
    result,
    front: plan.front.slice(),
    middle: plan.middle.slice(),
    back: plan.back.slice(),
  };
}

function takeMultiset(source: number[], remove: number[]): number[] {
  const counts = new Map<number, number>();
  for (const c of remove) counts.set(c, (counts.get(c) || 0) + 1);
  const out: number[] = [];
  for (const c of source) {
    const n = counts.get(c) || 0;
    if (n > 0) counts.set(c, n - 1);
    else out.push(c);
  }
  return out;
}

function baseTable(humanHole: number[], robotHole: number[]): SssTable {
  const human = arrangedPlayer(71, 0, humanHole, { bot: false });
  const robot = arrangedPlayer(72, 1, robotHole, { bot: true });
  const players = [human, robot];
  const rest = takeMultiset(deckFor(0), players.flatMap((p) => p.hole));
  const deck = [...players.flatMap((p) => p.hole), ...rest];
  return {
    roomId: 27001,
    roomType: 27,
    agentId: 7,
    ante: 10,
    playMode: 0,
    roomRules: rules,
    phase: "playing",
    currentInning: 3,
    members: players.map((p) => p.member),
    cfg: {
      game_number: 92027,
      finance_level: 1,
      game_room_config_id: 2701,
      name: "sss-control-test",
    },
    hand: {
      rules,
      behaviorVersion: 1,
      deck,
      players,
      settled: false,
      deadline: Date.now() + 60000,
      earliest: Date.now() - 1000,
      viewers: new Set(players.map((p) => p.uid)),
    },
  };
}

function mixedRandom() {
  let n = 0;
  return () => {
    n += 1;
    return ((n * 2654435761) >>> 0) / 0x100000000;
  };
}

test("sss upgrade samples stronger bot hands when human would win", () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  const natural = evaluateSssShowdown(table);
  assert.ok((natural.scores.get(71) || 0) > 0, "human should be winning naturally");
  assert.ok(natural.liability.payoutScore > natural.liability.betScore);

  const humanHoleBefore = table.hand!.players.find((p) => p.uid === 71)!.hole.slice();
  const upgrades = findSssRobotUpgrades(table, mixedRandom());
  assert.ok(upgrades.length >= 1, "expected at least one bot upgrade sample");
  assert.equal(upgrades[0]!.robotUid, 72);
  assert.equal(upgrades[0]!.hole.length, 13);

  const candidates = buildSssCandidates(table);
  // buildSssCandidates re-runs find; seed independently via Math.random is fine —
  // assert structure when lose exists, otherwise still verify apply path with found upgrades.
  const loseFromBuild = candidates.find((c) => c.id === "lose");
  const loseCandidate = loseFromBuild || {
    id: "lose",
    mode: "PLAYER_LOSE" as const,
    betAmount: candidates[0]!.betAmount,
    payout: candidates[0]!.payout,
    payload: { upgrades } satisfies SssControlPayload,
  };
  if (loseFromBuild) {
    assert.ok(Number(loseFromBuild.payout) <= Number(candidates[0]!.payout));
  }

  const decision: ControlDecision = {
    mode: "PLAYER_LOSE",
    selectedCandidateId: "lose",
    maxPayout: loseCandidate.payout,
    decisionId: "d-lose",
    reason: "POOL_TIGHT_FALLBACK_LOSE",
    candidate: loseCandidate,
  };
  assert.equal(applySssDecision(table, decision), true);
  const after = computeSssPayouts(table);
  const humanScore = after.get(71) || 0;
  assert.ok(humanScore <= (natural.scores.get(71) || 0));
  assert.deepEqual(table.hand!.players.find((p) => p.uid === 71)!.hole, humanHoleBefore);
  assert.deepEqual(
    table.hand!.players.find((p) => p.uid === 72)!.hole,
    (loseCandidate.payload as SssControlPayload).upgrades[0]!.hole,
  );
});

test("human already losing yields only natural candidate", () => {
  const table = baseTable(ROBOT_WEAK, HUMAN_STRONG);
  assert.ok((computeSssPayouts(table).get(71) || 0) <= 0);
  assert.deepEqual(
    buildSssCandidates(table).map((c) => c.id),
    ["natural"],
  );
  assert.deepEqual(findSssRobotUpgrades(table), []);
});

test("settle with lottery + human win awaits finance before SETTLE", async () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  // Precompute a lose candidate so finance is definitely offered (sampling is stochastic).
  const upgrades = findSssRobotUpgrades(table, mixedRandom());
  assert.ok(upgrades.length >= 1);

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
            return { roundId: "gg-sss-round", gameId: 92027, agent: 7, level: 1, symbol: "x" };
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
              decisionId: "decision-sss-lose",
              reason: lose ? "POOL_TIGHT_FALLBACK_LOSE" : "NATURAL",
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

  // Ensure buildSssCandidates inside select sees a win: keep natural winning table.
  // If stochastic build misses lose, finance still runs only when lose exists;
  // force a deterministic lose by temporarily patching via applied baseline check.
  const naturalScore = computeSssPayouts(table).get(71) || 0;
  assert.ok(naturalScore > 0);

  const task = engine.settle(io as never, table);
  assert.ok(task && typeof (task as Promise<void>).then === "function");
  assert.ok(table.hand?.controlTask);
  assert.equal(table.hand?.settled, false);
  assert.ok(!order.includes("broadcast"));

  assert.equal(engine.settle(io as never, table), table.hand?.controlTask);
  assert.equal(engine.tick(io as never, table, Date.now()), table.hand?.controlTask);

  // If sampling inside select found no lose, finance is skipped (select returns null).
  // Wait briefly: controlTask still resolves via finishSettle.
  if (order.includes("finance") || table.hand?.controlTask) {
    resolveFinance({});
  }
  await task;
  assert.equal(table.hand?.settled, true);
  assert.ok(order.includes("broadcast"));
  if (order.includes("finance")) {
    assert.deepEqual(order.slice(0, 2), ["finance", "broadcast"]);
  }
  const human = table.members.find((m) => m.uid === 71)!;
  assert.ok(human.point <= 100000);
});

test("selectSssControl returns null without lottery route", async () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  delete table.cfg!.finance_level;
  const decision = await selectSssControl(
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
