import assert from "node:assert/strict";
import test from "node:test";
import * as admission from "../../../game-server/src/core/seat/admission";
import type {
  SeatTickContext,
  SeatTickGame,
  SeatTickTable,
} from "../../../game-server/src/core/seat/types";
import {
  parseRobotPolicy,
  setRobotPolicyProvider,
} from "../../../game-server/src/core/robot/policy";

function fixture() {
  let starts = 0,
    plays = 0,
    expires = 0;
  const table: SeatTickTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind: "normal",
    createdAt: Date.now(),
    currentInning: 1,
    phase: "playing",
    startAt: 0,
    hand: {},
    botTarget: 0,
    cfg: { robot_behavior: { joinProbability: 0, leaveProbability: 0 } },
    members: [
      { uid: 42, pos: 0, point: 200 },
      { uid: 43, pos: 1, point: 300 },
    ],
    observers: [],
  };
  const events: string[] = [];
  const ctx: SeatTickContext = {
    table,
    io: {
      broadcast() {},
      prepareRoundSeats() {
        events.push("prepare");
      },
    },
  };
  const game: SeatTickGame = {
    config: { startDelayMs: 10 },
    maxPeople: () => 4,
    minPeople: () => 2,
    seated: (room) => admission.seated(room),
    queueStart: (room) => admission.queueStart(game, room),
    expirePendingCarry() {
      expires++;
      return new Set();
    },
    roomInfo: (room) => ({
      roomId: room.roomId,
      roomType: room.roomType,
      currentInning: room.currentInning,
      gameTime: 28800,
      leftTime: 28800,
      maxPeople: 4,
      roomState: 1,
      memberList: [],
      OBmemberList: [],
      roomStart: true,
      memberNum: 2,
    }),
    startRound() {
      starts++;
      events.push("start");
      return true;
    },
    playTick() {
      plays++;
      events.push("play");
      return false;
    },
    defaultBuyIn: () => 100,
    publicMember: (member) => member,
    watch() {},
    onStandUp() {},
    onSitDown() {},
    onCarryScore() {},
    onLeave: () => 0,
  };
  return { table, ctx, game, events, counts: () => ({ starts, plays, expires }) };
}

test("cash tick preserves the original asynchronous hook and room references across replacement", async () => {
  const f = fixture();
  let release!: () => void;
  const hand = f.table.hand,
    members = f.table.members;
  const task = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.game.playTick = (ctx, now) => {
    assert.equal(ctx, f.ctx);
    assert.equal(ctx.table.hand, hand);
    assert.ok(now > 0);
    return task;
  };
  try {
    for (const revision of [0, 1]) {
      const module = admission;
      assert.equal(module.tick(f.game, f.ctx), task);
    }
    assert.equal(f.table.members, members);
    release();
    await task;
  } finally {
    release();
  }
});

test("tick retains synchronous engine results and prepares seat coordinates only before a new hand", () => {
  const f = fixture();
  assert.equal(admission.tick(f.game, f.ctx), false);
  assert.deepEqual(f.events, ["play"]);
  f.events.length = 0;
  f.table.hand = null;
  f.table.phase = "starting";
  assert.equal(admission.tick(f.game, f.ctx), true);
  assert.deepEqual(f.events, ["prepare", "start"]);
  assert.deepEqual(f.counts(), { starts: 1, plays: 1, expires: 2 });
});

test("robots off clears seated bots before startRound without waiting robot.tick", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off" }));
  const f = fixture();
  f.table.hand = null;
  f.table.phase = "starting";
  f.table.startAt = Date.now() - 1;
  f.table.members = [
    { uid: 42, pos: 0, point: 200, bot: false },
    { uid: 90000001, pos: 1, point: 300, bot: true, name: "Bot1" },
  ];
  let stood = 0;
  f.game.onStandUp = (ctx) => {
    assert.equal(ctx.session.bot, true);
    stood += 1;
    f.table.members = f.table.members.filter((m) => m.uid !== ctx.session.userId);
  };
  // Below minPeople after bots leave → must not start.
  f.game.minPeople = () => 2;
  assert.equal(admission.tick(f.game, f.ctx), undefined);
  assert.equal(stood, 1);
  assert.equal(f.table.members.some((m) => m.bot), false);
  assert.equal(f.counts().starts, 0);

  // Enough humans without bots → start proceeds.
  f.table.phase = "starting";
  f.table.startAt = Date.now() - 1;
  f.table.members = [
    { uid: 42, pos: 0, point: 200, bot: false },
    { uid: 43, pos: 1, point: 300, bot: false },
  ];
  assert.equal(admission.tick(f.game, f.ctx), true);
  assert.equal(f.counts().starts, 1);
});

test("enabling robots for an agent lets already-seated humans start a hand together", (t) => {
  t.after(() => setRobotPolicyProvider(null));
  setRobotPolicyProvider(() => parseRobotPolicy({ mode: "off", agents: { 7: "on" } }));
  const f = fixture();
  Object.assign(f.table, {
    agentId: 7,
    phase: "idle",
    hand: null,
    members: [
      { uid: 42, pos: 0, point: 200, bot: false },
      { uid: 43, pos: 1, point: 200, bot: false },
    ],
  });
  f.game.minPeople = () => 2;
  admission.queueStart(f.game, f.table);
  assert.equal(f.table.phase, "starting");
  f.table.startAt = Date.now() - 1;
  assert.equal(admission.tick(f.game, f.ctx), true);
  assert.equal(f.table.members.some((member) => member.bot), false);
});

test("cash payout barriers, standby rooms and suspended rooms cannot advance or start an engine", () => {
  for (const barrier of [
    "admissionTask",
    "roundAdmission",
    "partialCarryOut",
    "standby",
    "suspended",
  ]) {
    const f = fixture();
    if (barrier === "admissionTask") f.table.admissionTask = Promise.resolve();
    if (barrier === "roundAdmission") f.table.roundAdmission = { inning: 1, payouts: [] };
    if (barrier === "partialCarryOut")
      f.table.partialCarryOut = {
        member: f.table.members[0],
        session: { userId: 42 },
        amount: 100,
        reserved: false,
        credited: false,
        persisted: false,
      };
    if (barrier === "standby") f.table.standby = true;
    if (barrier === "suspended") {
      f.table.members = [];
      f.table.hand = null;
      f.table.phase = "idle";
      f.table.currentInning = 0;
      f.table.humanPresenceSeen = false;
    }
    assert.equal(admission.tick(f.game, f.ctx), undefined, barrier);
    assert.equal(f.counts().starts, 0, barrier);
    assert.equal(f.counts().plays, 0, barrier);
  }
});

test("tournament pause and rest gates hold only the next hand while active and expired cash hands retain their original result", () => {
  for (const flag of ["finished", "paused", "closed"] as const) {
    const f = fixture();
    f.table.mtt = { [flag]: true };
    assert.equal(admission.tick(f.game, f.ctx), undefined);
    assert.equal(f.counts().plays, 0);
  }
  for (const clock of [{ pauseRequested: true }, { waitingIndex: 0 }]) {
    const f = fixture();
    f.table.mtt = { clock };
    f.table.roomType = 101;
    f.table.hand = null;
    f.table.phase = "starting";
    assert.equal(admission.tick(f.game, f.ctx), undefined);
    assert.equal(f.counts().starts, 0);
    f.table.hand = {};
    f.table.phase = "playing";
    assert.equal(
      admission.tick(f.game, f.ctx),
      false,
      "an active hand completes before a requested rest",
    );
  }
  const expired = fixture();
  expired.table.createdAt = Date.now() - 28800001;
  assert.equal(admission.tick(expired.game, expired.ctx), false);
  expired.table.closing = true;
  assert.equal(admission.tick(expired.game, expired.ctx), undefined);
  assert.equal(expired.counts().plays, 1);
});
