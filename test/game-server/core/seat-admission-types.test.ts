import assert from "node:assert/strict";
import test from "node:test";
import { afterRound, flushPartialCarryOut } from "../../../game-server/src/core/seat-admission.ts";
import type {
  SeatAdmissionContext,
  SeatAdmissionGame,
  SeatAdmissionTable,
  SeatCashSession,
} from "../../../game-server/src/core/seat-admission-types.ts";
import { initializeRoomStats } from "../../../game-server/src/core/room-features.ts";
import { roomRuntimeFixture } from "../../fixtures/hot-room-runtime.mts";

function fixture() {
  const session: SeatCashSession = { userId: 42, agentId: 7, wallet: 100 };
  const member = { uid: 42, point: 20, standAfterRound: true };
  const table: SeatAdmissionTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    kind: "normal",
    createdAt: Date.now(),
    phase: "idle",
    members: [member],
    observers: [],
    carryMin: 100,
  };
  initializeRoomStats(table).settledInning = 1;
  const errors: unknown[][] = [];
  const ctx: SeatAdmissionContext = {
    table,
    session,
    io: { broadcast() {}, sendUser() {}, sessionFor: () => session },
    runtime: {
      log: {
        error(...args) {
          errors.push(args);
        },
      },
    },
  };
  const game: SeatAdmissionGame = {
    flushPartialCarryOut(context) {
      return flushPartialCarryOut(game, context);
    },
    watch(room, person) {
      room.observers.push({ uid: person.userId, point: 0 });
    },
    seated(room) {
      return room.members.filter((player) => player.point > 0);
    },
    minPeople: () => 2,
    shouldStandAfterRound: (_room, player) => player.point < 100,
    pushRoomSnapshot() {},
  };
  return { ctx, game, table, member, session, errors };
}

test("confirmed post-hand credit survives persistence failure without a second payout or a new ledger", async () => {
  const f = fixture();
  let credits = 0,
    persists = 0,
    fail = true;
  f.ctx.wallet = {
    credit(session: SeatCashSession, amount: number) {
      credits++;
      session.wallet! += amount;
      return { ok: true };
    },
    async persist() {
      persists++;
      if (fail) throw Error("persist unavailable");
    },
  };
  const task = afterRound(f.game, f.ctx)!;
  const ledger = f.table.roundAdmission!,
    payout = ledger.payouts[0];
  await assert.rejects(task, /persist unavailable/);
  await Promise.resolve();
  assert.equal(payout.credited, true);
  assert.equal(payout.persisted, false);
  assert.equal(payout.removed, false);
  assert.equal(f.table.members[0], f.member);
  assert.equal(f.member.point, 0);
  assert.equal(f.session.wallet, 120);
  assert.equal(credits, 1);
  fail = false;
  const retry = afterRound(f.game, f.ctx)!;
  assert.equal(f.table.roundAdmission, ledger);
  await retry;
  assert.equal(credits, 1);
  assert.equal(persists, 2);
  assert.equal(payout.persisted, true);
  assert.equal(payout.removed, true);
  assert.equal(f.table.members.length, 0);
  assert.equal(f.table.observers[0].uid, 42);
  assert.equal(f.table.roundAdmission, undefined);
  assert.equal(f.errors.length, 1);
});

test("replaced admission modules share a pending partial payout and preserve its original confirmation fields", async () => {
  const f = fixture(),
    runtime = roomRuntimeFixture();
  let release!: () => void,
    credits = 0,
    persists = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.table.partialCarryOut = {
    member: f.member,
    session: f.session,
    amount: 5,
    reserved: false,
    credited: false,
    persisted: false,
  };
  const payout = f.table.partialCarryOut;
  f.ctx.wallet = {
    async credit() {
      credits++;
      await gate;
      return { ok: true };
    },
    async persist() {
      persists++;
    },
  };
  try {
    runtime.write(0);
    const old = (await runtime.load(
      "core/seat-admission.ts",
      0,
    )) as typeof import("../../../game-server/src/core/seat-admission.ts");
    const first = old.flushPartialCarryOut(f.game, f.ctx)!;
    runtime.write(1);
    const next = (await runtime.load(
      "core/seat-admission.ts",
      1,
    )) as typeof import("../../../game-server/src/core/seat-admission.ts");
    const joined = next.flushPartialCarryOut(f.game, f.ctx);
    assert.equal(joined, first);
    assert.equal(f.table.partialCarryOut, payout);
    assert.equal(payout.credited, false);
    release();
    await first;
    assert.equal(credits, 1);
    assert.equal(persists, 1);
    assert.equal(payout.credited, true);
    assert.equal(payout.persisted, true);
    assert.equal(f.table.partialCarryOut, undefined);
  } finally {
    release();
    runtime.close();
  }
});
