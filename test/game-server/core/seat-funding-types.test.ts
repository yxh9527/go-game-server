import assert from "node:assert/strict";
import test from "node:test";
import * as funding from "../../../game-server/src/core/seat-admission.ts";
import type {
  SeatFundingContext,
  SeatFundingGame,
  SeatFundingSession,
  SeatFundingTable,
} from "../../../game-server/src/core/seat-funding-types.ts";
import { createWallet } from "../../../game-server/src/wallet/index.ts";
import { PUSH } from "../../../game-server/src/messages.ts";
import { roomRuntimeFixture } from "../../fixtures/hot-room-runtime.mts";

function fixture() {
  const session: SeatFundingSession = { userId: 42, agentId: 7, wallet: 200 };
  const table: SeatFundingTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind: "normal",
    createdAt: Date.now(),
    phase: "idle",
    members: [],
    observers: [],
    carryMin: 100,
  };
  const wallet = createWallet({ mode: "local", local_balance: 0 });
  const messages: { id: number; payload: unknown }[] = [];
  const send = (id: number, payload?: unknown): void => {
    messages.push({ id, payload });
  };
  const ctx: SeatFundingContext = {
    table,
    session,
    wallet,
    io: {
      broadcast: send,
      forEachPlayer(visit) {
        visit(session);
      },
    },
    send,
  };
  let starts = 0,
    seated = 0;
  const game: SeatFundingGame = {
    config: {},
    maxPeople: () => 3,
    nextSeat: () => 0,
    roomPolicy: () => ({}),
    buyIn: () => 100,
    afterSit() {
      seated++;
    },
    queueStart() {
      starts++;
    },
    publicMember: (member) => member,
    pushRoomSnapshot() {},
    sit: (room, player, host, options) => funding.sit(game, room, player, host, options),
    watch: (room, player) => funding.watch(game, room, player),
    carryPanel: (room, player) => funding.carryPanel(game, room, player),
    expirePendingCarry: (context, now) => funding.expirePendingCarry(game, context, now),
  };
  return { session, table, wallet, messages, ctx, game, counts: () => ({ starts, seated }) };
}

test("replacement funding code retains the original chair deadline and never funds a timed-out stale panel", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  try {
    runtime.write(0);
    const old = (await runtime.load("core/seat-admission.ts", 0)) as typeof funding;
    old.onSitDown(f.game, f.ctx);
    const member = f.table.members[0],
      deadline = member.carryDeadline!;
    assert.ok(deadline > Date.now());
    runtime.write(1);
    const next = (await runtime.load("core/seat-admission.ts", 1)) as typeof funding;
    next.onSitDown(f.game, f.ctx);
    assert.equal(f.table.members[0], member);
    assert.equal(member.carryDeadline, deadline);
    assert.equal(f.table.members.length, 1);
    assert.equal(next.expirePendingCarry(f.game, f.ctx, deadline - 1).size, 0);
    assert.deepEqual([...next.expirePendingCarry(f.game, f.ctx, deadline)], [42]);
    assert.equal(next.expirePendingCarry(f.game, f.ctx, deadline + 1).size, 0);
    assert.equal(f.table.observers.length, 1);
    assert.equal(f.messages.filter((message) => message.id === PUSH.USER_STANDUP_ROOM).length, 1);
    next.onCarryIn(f.game, f.ctx);
    next.onCarryScore(f.game, { ...f.ctx, body: { carryIn: 1 } });
    assert.equal(f.table.members.length, 0);
    assert.equal(f.wallet.carryRecord(f.session), null);
    assert.equal(f.session.wallet, 200);
    assert.deepEqual(f.counts(), { starts: 0, seated: 0 });
  } finally {
    runtime.close();
  }
});

test("funding rejects invalid or unaffordable amounts before reserving and preserves a confirmed seat across replacement", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  funding.onSitDown(f.game, f.ctx);
  const member = f.table.members[0],
    deadline = member.carryDeadline!;
  for (const carryIn of [
    undefined,
    "invalid",
    NaN,
    Infinity,
    -1,
    0,
    0.5,
    Number.MAX_SAFE_INTEGER,
    3,
  ]) {
    funding.onCarryScore(f.game, { ...f.ctx, body: { carryIn } });
    assert.equal(member.point, 0);
    assert.equal(member.carryDeadline, deadline);
    assert.equal(f.wallet.carryRecord(f.session), null);
  }
  funding.onCarryScore(f.game, { ...f.ctx, body: { carryIn: "1.25" } });
  const reservation = f.wallet.carryRecord(f.session)!;
  assert.equal(reservation.amount, 125);
  assert.equal(member.point, 125);
  assert.equal(member.carryDeadline, undefined);
  assert.equal(f.session.wallet, 200, "a carry reserves balance rather than debiting it twice");
  assert.deepEqual(f.counts(), { starts: 1, seated: 1 });
  try {
    runtime.write(1);
    const next = (await runtime.load("core/seat-admission.ts", 1)) as typeof funding;
    assert.equal(next.sit(f.game, f.table, f.session, f.ctx, { buyIn: 100 }), member);
    assert.equal(f.wallet.carryRecord(f.session)!.token, reservation.token);
    assert.equal(member.point, 125);
    assert.equal(next.expirePendingCarry(f.game, f.ctx, deadline).size, 0);
    const panel = next.carryPanel(f.game, f.table, f.session);
    assert.equal(panel.carryBalance, 125);
    assert.equal(panel.accountBalance, 75);
    assert.equal(panel.leftTime, 0);
    assert.deepEqual(f.counts(), { starts: 1, seated: 1 });
  } finally {
    runtime.close();
  }
});
