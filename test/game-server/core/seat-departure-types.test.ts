import assert from "node:assert/strict";
import test from "node:test";
import * as departure from "../../../game-server/src/core/seat-admission.ts";
import type {
  SeatDepartureContext,
  SeatDepartureGame,
  SeatDepartureTable,
} from "../../../game-server/src/core/seat-departure-types.ts";
import type {
  SeatAdmissionGame,
  SeatCashSession,
} from "../../../game-server/src/core/seat-admission-types.ts";
import type {
  SeatFundingMember,
  SeatFundingSession,
} from "../../../game-server/src/core/seat-funding-types.ts";
import { initializeRoomStats } from "../../../game-server/src/core/room-features.ts";
import { createWallet } from "../../../game-server/src/wallet/index.ts";
import { PUSH } from "../../../game-server/src/messages.ts";
import { roomRuntimeFixture } from "../../fixtures/hot-room-runtime.mts";

function fixture() {
  let implementation = departure,
    hold = false,
    folds = 0,
    credits = 0,
    persists = 0;
  const session: SeatFundingSession = { userId: 42, agentId: 7, wallet: 1000 };
  const member: SeatFundingMember = { uid: 42, pos: 0, point: 500 };
  const table: SeatDepartureTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind: "normal",
    createdAt: Date.now(),
    phase: "idle",
    members: [member],
    observers: [],
    carryMin: 100,
  };
  const messages: { id: number; payload: unknown }[] = [];
  const send = (id: number, payload?: unknown): void => {
    messages.push({ id, payload });
  };
  const wallet = {
    credit(player: SeatCashSession, amount: number) {
      credits++;
      player.wallet! += amount;
      return { ok: true };
    },
    async persist() {
      persists++;
    },
  };
  const ctx: SeatDepartureContext = {
    table,
    session,
    wallet,
    body: { carryOutAmount: 100 },
    send,
    io: { broadcast: send, sendUser: (_uid, id, payload) => send(id, payload) },
  };
  const admission: SeatAdmissionGame = {
    flushPartialCarryOut: (context) => implementation.flushPartialCarryOut(admission, context),
    watch(room, player) {
      room.observers.push({ uid: player.userId, point: player.wallet });
    },
    seated: (room) => room.members.filter((player) => player.point > 0),
    minPeople: () => 2,
    shouldStandAfterRound: () => false,
    pushRoomSnapshot() {},
  };
  const game: SeatDepartureGame = {
    isUnsettledParticipant: (room, uid) => implementation.isUnsettledParticipant(room, uid),
    holdSeatUntilRoundEnd: () => hold,
    abandonIfPlaying() {
      folds++;
    },
    flushPartialCarryOut: (context) => implementation.flushPartialCarryOut(admission, context),
    watch: (room, player) => admission.watch(room, player),
    pushRoomSnapshot() {},
  };
  return {
    session,
    member,
    table,
    wallet,
    ctx,
    game,
    admission,
    messages,
    counts: () => ({ folds, credits, persists }),
    hold() {
      hold = true;
    },
    replace(module: typeof departure) {
      implementation = module;
    },
  };
}

test("a partial cash-out keeps its original amount, task and confirmation progress across replacement and failed persistence", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  let release!: () => void,
    fail = true;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.wallet.persist = async () => {
    await gate;
    if (fail) throw Error("persist unavailable");
  };
  try {
    runtime.write(0);
    const old = (await runtime.load("core/seat-admission.ts", 0)) as typeof departure;
    f.replace(old);
    const response = old.onCarryOut(f.game, f.ctx);
    const ledger = f.table.partialCarryOut!,
      task = f.table.partialCarryOutTask!;
    assert.equal(f.member.point, 400);
    await Promise.resolve();
    assert.equal(ledger.credited, true);
    assert.equal(ledger.persisted, false);
    runtime.write(1);
    const next = (await runtime.load("core/seat-admission.ts", 1)) as typeof departure;
    f.replace(next);
    assert.equal(next.onCarryOut(f.game, { ...f.ctx, body: { carryOutAmount: 200 } }), true);
    assert.equal(next.flushPartialCarryOut(f.admission, f.ctx), task);
    assert.equal(f.table.partialCarryOut, ledger);
    assert.equal(ledger.amount, 100);
    assert.equal(f.member.point, 400);
    release();
    await assert.rejects(Promise.resolve(response), /persist unavailable/);
    await Promise.resolve();
    fail = false;
    await next.flushPartialCarryOut(f.admission, f.ctx);
    assert.equal(f.counts().credits, 1);
    assert.equal(f.session.wallet, 1100);
    assert.equal(f.member.point, 400);
    assert.equal(ledger.persisted, true);
    assert.equal(f.table.partialCarryOut, undefined);
    assert.deepEqual(f.messages.findLast((message) => message.id === PUSH.CARRY_OUT_RES)?.payload, {
      status: 1,
      point: 400,
    });
  } finally {
    release();
    runtime.close();
  }
});

test("a departing live-hand player retains the original seat and session until settlement after replacement", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  f.table.hand = { statsPlayers: [{ member: f.member }] };
  f.table.phase = "playing";
  const hand = f.table.hand;
  departure.onStandUp(f.game, f.ctx);
  assert.equal(f.member.standAfterRound, true);
  assert.equal(f.counts().folds, 0);
  assert.equal(f.counts().credits, 0);
  assert.equal(departure.canExitRoom(f.table, f.session), false);
  f.hold();
  assert.equal(departure.onLeave(f.game, f.ctx), 0);
  assert.equal(f.member.departureSession, f.session);
  assert.equal(f.member.pendingDeparture, true);
  try {
    runtime.write(1);
    const next = (await runtime.load("core/seat-admission.ts", 1)) as typeof departure;
    f.replace(next);
    assert.equal(f.table.hand, hand);
    assert.equal(f.table.members[0], f.member);
    assert.equal(next.isUnsettledParticipant(f.table, 42), true);
    assert.equal(f.counts().credits, 0);
    f.table.hand = null;
    f.table.phase = "idle";
    initializeRoomStats(f.table).settledInning = 1;
    await next.afterRound(f.admission, f.ctx);
    assert.equal(f.member.point, 0);
    assert.equal(f.session.wallet, 1500);
    assert.equal(f.table.members.length, 0);
    assert.equal(
      f.table.observers.length,
      0,
      "a disconnected player is not re-added as an observer",
    );
    assert.deepEqual(f.counts(), { folds: 0, credits: 1, persists: 1 });
    assert.equal(next.canExitRoom(f.table, f.session), true);
  } finally {
    runtime.close();
  }
});

test("reserved seats release their original carry on standing or leaving without another credit or returned payout", () => {
  for (const action of ["stand", "leave"]) {
    const f = fixture(),
      wallet = createWallet({ mode: "local", local_balance: 0 });
    f.ctx.wallet = wallet;
    wallet.reserveCarry(f.session, f.member, f.table, 200);
    assert.equal(f.member.point, 200);
    assert.equal(f.session.wallet, 1000);
    if (action === "stand") departure.onStandUp(f.game, f.ctx);
    else assert.equal(departure.onLeave(f.game, f.ctx), 0);
    assert.equal(f.session.wallet, 1000);
    assert.equal(wallet.carryRecord(f.session), null);
    assert.equal(f.table.members.length, 0);
    assert.equal(f.table.observers.length, action === "stand" ? 1 : 0);
    assert.equal(f.counts().credits, 0);
  }
});
