import assert from "node:assert/strict";
import test from "node:test";
import * as robots from "../../../game-server/src/core/robot.ts";
import { SeatGame } from "../../../game-server/src/core/SeatGame.ts";
import type {
  SeatTickContext,
  SeatTickGame,
  SeatTickTable,
} from "../../../game-server/src/core/seat-tick-types.ts";
import type {
  HundredRobotContext,
  HundredRobotGame,
  HundredRobotProfile,
  HundredRobotTable,
} from "../../../game-server/src/core/robot-types.ts";
import { roomRuntimeFixture } from "../../fixtures/hot-room-runtime.mts";

test("replacement robot code finishes the original pending carry with the same profile and simulated balance", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const game = new SeatGame({
    id: "demo",
    kind: "normal",
    roomTypes: [19],
    maxPeople: 3,
    minPeople: 2,
    defaultCarryMin: 100,
    robotBehavior: {
      joinProbability: 1,
      leaveProbability: 0,
      checkMinMs: 1000,
      checkMaxMs: 1000,
      carryMinMs: 1000,
      carryMaxMs: 1000,
    },
  });
  // SeatGame's public legacy table/context adapters are still a separate boundary.
  const table = game.createTable(700000, 19, {}) as unknown as SeatTickTable;
  const view = game as unknown as SeatTickGame;
  table.observers.push({ uid: 42, point: 1000 });
  const ctx: SeatTickContext = {
    table,
    io: { broadcast() {} },
    wallet: {
      debit() {
        assert.fail("robot used human debit");
      },
      credit() {
        assert.fail("robot used human credit");
      },
      persist() {
        assert.fail("robot used human persistence");
      },
    },
  };
  const runtime = roomRuntimeFixture();
  try {
    runtime.write(0);
    const old = (await runtime.load("core/robot.ts", 0)) as typeof robots;
    old.tickRoom(view, ctx, now, () => 0.5);
    now += 1000;
    old.tickRoom(view, ctx, now, () => 0.5);
    const state = table.robotTraffic!,
      member = table.members[0],
      profile = state.profiles.get(member.uid)!;
    const deadline = member.carryDeadline;
    assert.equal(member.point, 0);
    assert.equal(profile.buyIn, 100);
    assert.equal(profile.session.wallet, 500);
    table.cfg!.robot_behavior = { joinProbability: 0 };
    runtime.write(1);
    const next = (await runtime.load("core/robot.ts", 1)) as typeof robots;
    next.tickRoom(view, ctx, now, () => 0.5);
    assert.equal(member.carryDeadline, deadline);
    now += 1000;
    next.tickRoom(view, ctx, now, () => 0.5);
    assert.equal(table.robotTraffic, state);
    assert.equal(state.profiles.get(member.uid), profile);
    assert.equal(table.members[0], member);
    assert.equal(member.point, 100);
    assert.equal(member.carryDeadline, undefined);
    assert.equal(profile.session.wallet, 400);
    assert.equal(profile.session.wallet + member.point, 500);
  } finally {
    runtime.close();
  }
});

test("disabled hundred robots keep pending wagers through replacement and leave once the original inning is settled", async () => {
  const now = 1800000000000,
    uid = 91000001;
  const profile: HundredRobotProfile = {
    session: { userId: uid, bot: true, wallet: 400 },
    openingWallet: 500,
    inRoom: true,
    canJoinAt: now,
    joinedAt: now - 100000,
    inning: 1,
    betsLeft: 1,
    nextBetAt: now,
  };
  const state = {
    profiles: new Map([[uid, profile]]),
    nextUid: uid + 1,
    nextCheckAt: now + 10000,
    initialized: true,
  };
  const table: HundredRobotTable = {
    roomId: 700000,
    roomType: 5,
    inning: 1,
    people: 2,
    state: 2,
    hundredRobots: state,
    playerBets: new Map([[uid, [{ total: 100 }]]]),
    playerSessions: new Map([[uid, profile.session]]),
    visitors: new Set([42, uid]),
  };
  const game: HundredRobotGame = {
    config: { hundredRobotBehavior: { enabled: false } },
    betOptions: () => ({ minBet: 100, maxBet: 1000, areas: [{ areaId: 1, odds: 1 }] }),
    betState: () => 2,
    placeBet() {
      assert.fail("disabled robot placed a bet");
    },
  };
  const messages: unknown[] = [];
  const ctx: HundredRobotContext = {
    table,
    io: {
      broadcast(_id, payload) {
        messages.push(payload);
      },
    },
  };
  const runtime = roomRuntimeFixture();
  try {
    runtime.write(0);
    const old = (await runtime.load("core/robot.ts", 0)) as typeof robots;
    old.tickHundredRoom(game, ctx, now, () => 0.5);
    assert.equal(profile.inRoom, true);
    assert.equal(table.people, 2);
    runtime.write(1);
    const next = (await runtime.load("core/robot.ts", 1)) as typeof robots;
    next.tickHundredRoom(game, ctx, now + 1, () => 0.5);
    assert.equal(table.hundredRobots, state);
    assert.equal(state.profiles.get(uid), profile);
    assert.equal(profile.inRoom, true);
    table.hundredSettledInning = 1;
    next.tickHundredRoom(game, ctx, now + 2, () => 0.5);
    next.tickHundredRoom(game, ctx, now + 3, () => 0.5);
    assert.equal(profile.inRoom, false);
    assert.equal(table.people, 1);
    assert.equal(table.playerSessions!.has(uid), false);
    assert.equal(table.visitors!.has(uid), false);
    assert.equal(profile.session.wallet, 400);
    assert.equal(messages.length, 1);
    assert.equal(state.profiles.get(uid), profile);
  } finally {
    runtime.close();
  }
});
