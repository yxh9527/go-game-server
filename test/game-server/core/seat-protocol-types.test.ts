import assert from "node:assert/strict";
import test from "node:test";
import * as protocol from "../../../game-server/src/core/seat-admission.ts";
import type {
  SeatProtocolContext,
  SeatProtocolGame,
  SeatProtocolSession,
  SeatProtocolTable,
} from "../../../game-server/src/core/seat-protocol-types.ts";
import { PUSH, SEND } from "../../../game-server/src/messages.ts";
import { roomRuntimeFixture } from "../../fixtures/hot-room-runtime.mts";

function fixture() {
  const owner: SeatProtocolSession = { userId: 42, wallet: 1000, ws: {} },
    observer: SeatProtocolSession = { userId: 99, ws: {} };
  const table: SeatProtocolTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind: "normal",
    createdAt: Date.now(),
    currentInning: 3,
    phase: "playing",
    hand: {},
    members: [
      { uid: 42, pos: 1, point: 200, hole: [7, 8] },
      { uid: 43, pos: 3, point: 300, hole: [9, 10] },
    ],
    observers: [{ uid: 42 }, { uid: 99 }, { uid: 99 }],
  };
  const events: { scope: string; id?: number; socket?: object; payload?: unknown }[] = [];
  const snapshots: SeatProtocolContext[] = [];
  const actions: string[] = [];
  const ctx: SeatProtocolContext = {
    table,
    session: owner,
    send(id, payload) {
      events.push({ scope: "self", id, payload });
    },
    io: {
      broadcast(id, payload) {
        events.push({ scope: "broadcast", id, payload });
      },
      send(socket, id, payload) {
        events.push({ scope: "socket", socket, id, payload });
      },
      forEachPlayer(visit) {
        visit(owner);
        visit(observer);
      },
    },
  };
  const game: SeatProtocolGame = {
    config: {},
    maxPeople: () => 4,
    minPeople: () => 2,
    seated: (room) => room.members,
    extraRoomInfo: () => ({ gameTime: 1234, leftTime: 4321, playMode: 0 }),
    roomInfo: (room) => protocol.roomInfo(game, room),
    expirePendingCarry() {
      events.push({ scope: "expire" });
      return new Set();
    },
    onPlayingSnapshot(context) {
      snapshots.push(context);
      context.send(3260, {
        viewer: context.session.userId,
        cards: context.session.userId === 42 ? context.table.members[0].hole : [],
      });
    },
    onCarryOut() {
      actions.push("carryOut");
      return true;
    },
    isUnsettledParticipant: () => false,
    holdSeatUntilRoundEnd: () => false,
    onStandUp() {
      actions.push("stand");
    },
    onSitDown() {
      actions.push("sit");
    },
    onCarryIn() {
      actions.push("carryIn");
    },
    onCarryScore() {
      actions.push("carryScore");
    },
  };
  return { table, owner, observer, ctx, game, events, snapshots, actions };
}

test("room protocol retains sparse public seats, observer deduplication and login ordering before the private snapshot", () => {
  const f = fixture(),
    info = protocol.roomInfo(f.game, f.table);
  assert.equal(info.memberList.length, 4);
  assert.equal(info.memberList[0].state, 0);
  assert.equal(info.memberList[1].uid, 42);
  assert.equal(info.memberList[3].uid, 43);
  assert.equal(Object.hasOwn(info.memberList[1], "hole"), false);
  assert.deepEqual(
    info.OBmemberList.map((person) => person.uid),
    [99],
  );
  assert.equal(info.roomStart, true);
  assert.equal(info.currentInning, 3);
  assert.equal(info.gameTime, 1234);
  f.table.mtt = { id: 77 };
  const tournament = protocol.roomInfo(f.game, f.table);
  assert.equal(tournament.gameTime, 99999);
  assert.equal(tournament.leftTime, 99999);
  assert.equal(tournament.mttId, 77);
  protocol.onLoginRoom(f.game, f.ctx);
  assert.deepEqual(
    f.events.map((event) => event.id ?? event.scope),
    ["expire", PUSH.ROOM_INFO, PUSH.DZPK_PUSH_RANKINGLIST, PUSH.DZPK_PUSH_WATCHGAME, 3260],
  );
  assert.equal(f.snapshots[0], f.ctx);
});

test("replaced room protocol broadcasts the public room first and restores each private snapshot through its original socket", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  try {
    for (const revision of [0, 1]) {
      runtime.write(revision);
      const module = (await runtime.load("core/seat-admission.ts", revision)) as typeof protocol;
      module.pushRoomSnapshot(f.game, f.ctx);
    }
    assert.deepEqual(
      f.events.map((event) => event.scope),
      ["broadcast", "socket", "socket", "broadcast", "socket", "socket"],
    );
    assert.equal(f.events[0].id, PUSH.ROOM_INFO);
    assert.equal(f.events[1].socket, f.owner.ws);
    assert.equal(f.events[2].socket, f.observer.ws);
    assert.deepEqual(f.events[1].payload, { viewer: 42, cards: [7, 8] });
    assert.deepEqual(f.events[2].payload, { viewer: 99, cards: [] });
    assert.ok(f.snapshots.every((context) => context.table === f.table));
    assert.equal(f.snapshots[0].session, f.owner);
    assert.equal(f.snapshots[1].session, f.observer);
    const count = f.events.length;
    protocol.pushRoomSnapshot(f.game, { ...f.ctx, incrementalSeatUpdates: true });
    f.game.config.incrementalSeatUpdates = true;
    protocol.pushRoomSnapshot(f.game, f.ctx);
    assert.equal(
      f.events.length,
      count,
      "incremental updates must not reset the live client scene",
    );
  } finally {
    runtime.close();
  }
});

test("tournament cash controls and ranking requests are handled before replacing the original request body", () => {
  const f = fixture(),
    body = { carryIn: "original" };
  f.ctx.body = body;
  f.table.mtt = { id: 77 };
  for (const id of [
    SEND.SEND_SITDOWN,
    SEND.SEND_CARRYIN,
    SEND.SEND_CARRY_SCORE,
    SEND.SEND_STANDUP,
    SEND.CARRY_OUT_REQ,
    SEND.SEND_NEXT_ROUND_STANDUP,
  ]) {
    assert.equal(
      protocol.onMessage(f.game, f.ctx, id, { carryIn: 100, carryOutAmount: 100 }),
      true,
    );
    assert.equal(f.ctx.body, body);
  }
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.events, []);
  assert.equal(
    protocol.onMessage(f.game, f.ctx, SEND.DATA_REPORT, { buttonCode: "realtime_rank_main_btn" }),
    true,
  );
  assert.equal(f.ctx.body, body);
  assert.deepEqual(
    f.events.map((event) => event.id),
    [PUSH.DZPK_PUSH_RANKINGLIST, PUSH.DZPK_PUSH_WATCHGAME],
  );
});

test("message delegation returns the original carry-out task and preserves deferred standing across replacement", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  let release!: (value: boolean) => void;
  const task = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  f.game.onCarryOut = () => task;
  try {
    const request = { carryOutAmount: "unvalidated" };
    assert.equal(protocol.onMessage(f.game, f.ctx, SEND.CARRY_OUT_REQ, request), task);
    assert.equal(f.ctx.body, request);
    f.game.isUnsettledParticipant = () => true;
    protocol.onMessage(f.game, f.ctx, SEND.SEND_NEXT_ROUND_STANDUP, {});
    assert.equal(f.table.members[0].standAfterRound, true);
    assert.deepEqual(f.actions, []);
    runtime.write(1);
    const next = (await runtime.load("core/seat-admission.ts", 1)) as typeof protocol;
    next.onMessage(f.game, f.ctx, SEND.SEND_NEXT_ROUND_STANDUP, {});
    assert.equal(f.table.members[0].standAfterRound, false);
    f.game.isUnsettledParticipant = () => false;
    next.onMessage(f.game, f.ctx, SEND.SEND_NEXT_ROUND_STANDUP, {});
    assert.deepEqual(f.actions, ["stand"]);
    assert.equal(next.onMessage(f.game, f.ctx, -1, null), false);
    assert.deepEqual(f.ctx.body, {});
    release(true);
    assert.equal(await task, true);
  } finally {
    release(true);
    runtime.close();
  }
});
