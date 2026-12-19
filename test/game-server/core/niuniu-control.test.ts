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
  buildNiuniuPrepayItems,
  computeNiuniuPayouts,
  ensureNiuniuDealControllable,
  ensureNiuniuReservedOrForceLose,
  evaluateNiuniuShowdown,
  findNiuniuRobotUpgrade,
  findStrongerHole,
  humanNetScore,
  humanVisibleCardCount,
  isNiuniuHumanDealControllable,
  remainingDeckCards,
  selectNiuniuControl,
  weakenHumanUnseenHole,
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
    openingPoint: point,
    grab: opts.grab ?? null,
    bet: opts.bet ?? null,
    shown: opts.shown ?? false,
    combined: false,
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
  // SEAT_NET: payoutScore is net win (system liability), not stake+win.
  assert.equal(natural.liability.payoutScore, Math.max(0, natural.scores.get(human.uid) || 0));
  assert.ok(natural.liability.payoutScore > 0);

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

test("settle with lottery + human win awaits prepay before SETTLE", async () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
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
            return { roundId: "gg-niuniu-round", gameId: 92024, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectNiuniuControl must not run before PrePay");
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

  resolvePrepay({});
  await task;
  // PrePay natural first (no proactive finance control).
  assert.deepEqual(order, ["prepay", "broadcast"]);
  assert.equal(table.hand, null);
  const human = table.members.find((m) => m.uid === 71)!;
  assert.ok(human.point > 10000);
});

test("human will win: settle PrePays once; failure forces lose without retry", async () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  assert.ok(humanNetScore(table) > 0);
  const order: string[] = [];
  let reserves = 0;
  const errors: unknown[] = [];

  const io = {
    env: "prod",
    log: {
      error(...args: unknown[]) {
        errors.push(args[0]);
      },
    },
    wallet: {
      lotteryFor() {
        return {
          identity() {
            return { roundId: "gg-niuniu-prepay", gameId: 92024, agent: 7, level: 1, symbol: "x" };
          },
          async getPoolControlDecision() {
            order.push("finance");
            throw new Error("selectNiuniuControl must not run before PrePay");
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
        assert.ok(items.length >= 1);
        assert.ok(items.every((item) => Number.isSafeInteger(item.payout) && item.payout >= 0));
        throw Object.assign(new Error("pool short"), { code: "NO_ENOUGH_POOL" });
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

  await engine.settle(io as never, table);
  assert.deepEqual(order, ["prepay", "broadcast"]);
  assert.equal(reserves, 1);
  assert.ok(!order.includes("finance"));
  assert.ok(
    errors.some(
      (e) => typeof e === "string" && e.includes("forcing PLAYER_LOSE without retry"),
    ),
  );
  const human = table.members.find((m) => m.uid === 71)!;
  assert.ok(human.point <= 10000);
});

test("ensureNiuniuReservedOrForceLose skips PrePay when human already loses", async () => {
  const table = baseTable(ROBOT_WEAK, HUMAN_FOUR_ACES);
  assert.ok(humanNetScore(table) <= 0);
  let reserves = 0;
  await ensureNiuniuReservedOrForceLose(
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
  assert.ok(buildNiuniuPrepayItems(table).length >= 1);
});

test("PrePay items payout equals human net win (not stake+win)", () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  const score = computeNiuniuPayouts(table).get(71) || 0;
  assert.ok(score > 0);
  const items = buildNiuniuPrepayItems(table);
  const human = items.find((item) => Number(item.session.userId) === 71);
  assert.ok(human);
  assert.equal(human!.payout, score);
});

test("successful PrePay stores seatReserveOutcome for settle reuse", async () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  assert.ok(humanNetScore(table) > 0);
  await ensureNiuniuReservedOrForceLose(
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
        async awaitReserveLottery() {},
      },
      sessionFor(uid: number) {
        return { userId: uid, bot: uid !== 71, currency: "CNY" };
      },
    },
    table,
  );
  const outcome = (table.hand as { seatReserveOutcome?: unknown } | null | undefined)
    ?.seatReserveOutcome as {
    kind?: string;
    payouts?: { uid: number; payout: number }[];
  };
  assert.equal(outcome?.kind, "seat-prepay");
  assert.ok(Array.isArray(outcome?.payouts));
  assert.ok(outcome!.payouts!.some((row) => row.uid === 71 && row.payout > 0));
});

test("humanVisibleCardCount matches visibleCards: show/shown = full hand", () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  const human = table.hand!.players.find((p) => p.uid === 71)!;
  table.hand!.stage = "bet";
  human.shown = false;
  assert.equal(humanVisibleCardCount(table, human), rules.seeCardNo);
  table.hand!.stage = "show";
  assert.equal(humanVisibleCardCount(table, human), 5);
  assert.equal(weakenHumanUnseenHole(table, human), false);
  table.hand!.stage = "bet";
  human.shown = true;
  assert.equal(humanVisibleCardCount(table, human), 5);
  assert.equal(weakenHumanUnseenHole(table, human), false);
});

test("PrePay fail with shown robot weakens unseen or only logs; no net cap", async () => {
  const table = baseTable(HUMAN_FOUR_ACES, ROBOT_WEAK);
  table.hand!.players.find((p) => p.uid === 72)!.shown = true;
  assert.equal(findNiuniuRobotUpgrade(table), null);
  assert.ok(humanNetScore(table) > 0);
  const pointBefore = table.members.find((m) => m.uid === 71)!.point;
  const errors: unknown[] = [];
  await ensureNiuniuReservedOrForceLose(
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
  // Four aces sit in seeCardNo prefix → weaken of kicker usually fails → log only.
  // Never clamp settlement scores / member.point here.
  assert.equal(
    (table.hand as { forceHumanNetNonPositive?: boolean } | null)?.forceHumanNetNonPositive,
    undefined,
  );
  assert.equal(table.members.find((m) => m.uid === 71)!.point, pointBefore);
  assert.ok(
    humanNetScore(table) <= 0 ||
      errors.some(
        (e) =>
          typeof e === "string" &&
          (e.includes("broke unseen human cards") ||
            e.includes("no upgrade/weaken path") ||
            e.includes("keeping natural")),
      ),
  );
});

test("ensureNiuniuDealControllable redraws extreme human or leaves upgrade path", () => {
  // Royal flush (diamonds) — often unbeatable from remaining; deal helper should redraw or stay controllable.
  const ROYAL = [0, 9, 10, 11, 12];
  const table = baseTable(ROYAL, ROBOT_WEAK);
  table.hand!.bankerUid = 0;
  table.hand!.bankerMultiple = 1;
  const human = table.hand!.players[0]!;
  const holeBefore = human.hole.slice();
  const warns: unknown[] = [];
  ensureNiuniuDealControllable(
    {
      broadcast() {},
      log: {
        warn(...args: unknown[]) {
          warns.push(args[0]);
        },
      },
    } as never,
    table,
  );
  assert.ok(
    isNiuniuHumanDealControllable(table, human) ||
      warns.some((w) => typeof w === "string" && w.includes("deal not controllable")),
  );
  if (isNiuniuHumanDealControllable(table, human)) {
    const bots = table.hand!.players.filter((p) => p.bot);
    const alreadyStronger = bots.some((b) => compareHands(b.result, human.result) > 0);
    const upgrade =
      alreadyStronger ||
      findStrongerHole(remainingDeckCards(table), human.result, rules, -1) != null;
    assert.ok(upgrade);
    // Either hole redrawn weaker, or upgrade path existed/kept.
    assert.ok(
      alreadyStronger ||
        holeBefore.some((c, i) => c !== human.hole[i]) ||
        findStrongerHole(remainingDeckCards(table), human.result, rules, -1),
    );
  }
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
