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
  buildSssPrepayItems,
  computeSssPayouts,
  ensureSssDealControllable,
  ensureSssReservedOrForceLose,
  evaluateSssShowdown,
  findSssRobotUpgrades,
  humanNetScore,
  isSssDealControllable,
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
  // SEAT_NET: payoutScore is net win (system liability), not stake+win.
  assert.equal(natural.liability.payoutScore, Math.max(0, natural.scores.get(71) || 0));
  assert.ok(natural.liability.payoutScore > 0);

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

test("settle with lottery + human win awaits prepay before SETTLE", async () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  const upgrades = findSssRobotUpgrades(table, mixedRandom());
  assert.ok(upgrades.length >= 1);

  const order: string[] = [];
  let resolvePrepay!: (value: unknown) => void;
  const prepayGate = new Promise((resolve) => {
    resolvePrepay = resolve;
  });

  const io = {
    env: "dev",
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-sss-round", gameId: 92027, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectSssControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery() {
        order.push("prepay");
        await prepayGate;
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

  const naturalScore = computeSssPayouts(table).get(71) || 0;
  assert.ok(naturalScore > 0);

  const task = engine.settle(io as never, table);
  assert.ok(task && typeof (task as Promise<void>).then === "function");
  assert.ok(table.hand?.controlTask);
  assert.equal(table.hand?.settled, false);
  assert.ok(!order.includes("broadcast"));

  assert.equal(engine.settle(io as never, table), table.hand?.controlTask);
  assert.equal(engine.tick(io as never, table, Date.now()), table.hand?.controlTask);

  resolvePrepay({});
  await task;
  assert.equal(table.hand?.settled, true);
  assert.deepEqual(order, ["prepay", "broadcast"]);
  const human = table.members.find((m) => m.uid === 71)!;
  assert.ok(human.point > 0);
});

test("human will win: settle PrePays once; failure forces lose without retry", async () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  assert.ok(humanNetScore(table) > 0);
  const order: string[] = [];
  let reserves = 0;
  const logs: unknown[] = [];

  const io = {
    env: "prod",
    log: {
      error(...args: unknown[]) {
        logs.push(args[0]);
      },
      warn(...args: unknown[]) {
        logs.push(args[0]);
      },
    },
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-sss-prepay", gameId: 92027, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectSssControl must not run before PrePay");
          },
        };
      },
      async awaitReserveLottery(
        _table: unknown,
        _round: unknown,
        items: { payout: number }[],
      ) {
        order.push("prepay");
        reserves += 1;
        assert.equal(items.length >= 1, true);
        assert.equal(
          items.every((item) => Number.isSafeInteger(item.payout) && item.payout >= 0),
          true,
        );
        throw Object.assign(new Error("pool short"), { code: "NO_ENOUGH_POOL" });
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

  await engine.settle(io as never, table);
  assert.equal(order.join(","), "prepay,broadcast");
  assert.equal(reserves, 1);
  assert.equal(order.includes("finance"), false);
  assert.equal(
    logs.some((e) => typeof e === "string" && e.includes("PLAYER_LOSE")),
    true,
    `expected PrePay-fail log, got ${JSON.stringify(logs)}`,
  );
  const human = table.members.find((m) => m.uid === 71)!;
  assert.equal(human.point <= 100000, true);
});

test("ensureSssReservedOrForceLose skips PrePay when human already loses", async () => {
  const table = baseTable(ROBOT_WEAK, HUMAN_STRONG);
  assert.ok(humanNetScore(table) <= 0);
  let reserves = 0;
  await ensureSssReservedOrForceLose(
    {
      broadcast() {},
      wallet: {
        lotteryFor() {
          return {
            identity() {
              return { roundId: "x", gameId: 1, agent: 1, level: 1, symbol: "x" };
            },
          };
        },
        async awaitReserveLottery() {
          reserves += 1;
        },
      },
      sessionFor(uid: number) {
        return { userId: uid, bot: uid !== 71, currency: "CNY" };
      },
    },
    table,
  );
  assert.equal(reserves, 0);
  assert.ok(buildSssPrepayItems(table).length >= 1);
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

test("PrePay fail with no upgrade path only logs; no net cap", async () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  // No remaining shoe → sampling cannot upgrade the bot.
  table.hand!.deck = table.hand!.players.flatMap((p) => p.hole);
  assert.deepEqual(findSssRobotUpgrades(table, mixedRandom()), []);
  assert.ok(humanNetScore(table) > 0);
  const pointBefore = table.members.find((m) => m.uid === 71)!.point;
  const errors: unknown[] = [];
  await ensureSssReservedOrForceLose(
    {
      broadcast() {},
      log: {
        error(...args: unknown[]) {
          errors.push(args[0]);
        },
      },
      wallet: {
        lotteryFor() {
          return {
            identity() {
              return { roundId: "x", gameId: 1, agent: 1, level: 1, symbol: "x" };
            },
          };
        },
        async awaitReserveLottery() {
          throw Object.assign(new Error("pool short"), { code: "NO_ENOUGH_POOL" });
        },
      },
      sessionFor(uid: number) {
        return { userId: uid, bot: uid !== 71, currency: "CNY" };
      },
    },
    table,
  );
  assert.equal(
    (table.hand as { forceHumanNetNonPositive?: boolean } | null)?.forceHumanNetNonPositive,
    undefined,
  );
  assert.equal(table.members.find((m) => m.uid === 71)!.point, pointBefore);
  assert.ok(humanNetScore(table) > 0);
  assert.ok(
    errors.some(
      (e) =>
        typeof e === "string" &&
        (e.includes("keeping natural") || e.includes("no unshown robot upgrade")),
    ),
  );
});

test("ensureSssDealControllable reshuffles full deck and may change bot holes", () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  // Strip undealt shoe so bot upgrades cannot sample a stronger 13 — forces reshuffle.
  table.hand!.deck = table.hand!.players.flatMap((p) => p.hole.slice());
  assert.equal(isSssDealControllable(table, () => 0), false);
  const bot = table.hand!.players.find((p) => p.uid === 72)!;
  const botBefore = bot.hole.slice();
  let rngCalls = 0;
  const warns: unknown[] = [];
  const deckSize = deckFor(0).length;
  ensureSssDealControllable(
    {
      broadcast() {},
      log: {
        warn(...args: unknown[]) {
          warns.push(args[0]);
        },
      },
    } as never,
    table,
    2,
    () => {
      rngCalls += 1;
      return Math.random();
    },
  );
  assert.ok(rngCalls >= deckSize - 1);
  assert.ok(rngCalls >= 2 * (deckSize - 1) || isSssDealControllable(table, mixedRandom()));
  assert.ok(
    isSssDealControllable(table, mixedRandom()) ||
      warns.some((w) => typeof w === "string" && w.includes("deal not controllable")),
  );
  if (rngCalls >= deckSize - 1) {
    assert.ok(botBefore.some((c, i) => c !== bot.hole[i]), "bot hole should change on full redeal");
  }
});

test("ensureSssDealControllable exhaust keeps last deal and warns", () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  table.hand!.deck = table.hand!.players.flatMap((p) => p.hole.slice());
  assert.equal(isSssDealControllable(table, () => 0), false);
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  const bot = table.hand!.players.find((p) => p.uid === 72)!;
  const humanBefore = human.hole.slice();
  const botBefore = bot.hole.slice();
  const warns: unknown[] = [];
  ensureSssDealControllable(
    {
      broadcast() {},
      log: {
        warn(...args: unknown[]) {
          warns.push(args[0]);
        },
      },
    } as never,
    table,
    0,
    () => 0,
  );
  assert.ok(warns.some((w) => typeof w === "string" && w.includes("deal not controllable")));
  assert.deepEqual(human.hole, humanBefore);
  assert.deepEqual(bot.hole, botBefore);
});

test("camp humanNetScore is the sum of all humans (not a single-seat gate)", () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  const hand = table.hand!;
  const human2Hole = [29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41];
  const human2 = arrangedPlayer(73, 2, human2Hole, { bot: false });
  hand.players.push(human2);
  table.members.push(human2.member);
  const scores = computeSssPayouts(table);
  const h1 = scores.get(71) || 0;
  const h2 = scores.get(73) || 0;
  assert.equal(humanNetScore(table, scores), h1 + h2);
  const showdown = evaluateSssShowdown(table);
  assert.equal(showdown.liability.payoutScore, Math.max(0, h1) + Math.max(0, h2));
});

test("ensureSssDealControllable skips when no bot", () => {
  const table = baseTable(HUMAN_STRONG, ROBOT_WEAK);
  for (const p of table.hand!.players) {
    p.bot = false;
    p.member.bot = false;
  }
  let rngCalls = 0;
  ensureSssDealControllable(
    { broadcast() {}, log: { warn() {} } } as never,
    table,
    40,
    () => {
      rngCalls += 1;
      return 0;
    },
  );
  assert.equal(rngCalls, 0);
});
