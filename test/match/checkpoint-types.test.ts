import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { processTournamentCheckpoint } from "../../match/src/tables.ts";
import { tournamentEliminationOrder } from "../../shared/tournament-ranking.ts";
import { isTournamentParticipant } from "../../shared/tournament-snapshot.ts";
import type { MatchPaymentEntry } from "../../match/src/registration-types.ts";
import type {
  MatchCheckpoint,
  MatchCheckpointContext,
  MatchCheckpointResponse,
  MatchCheckpointRow,
  MatchCheckpointState,
  MatchCheckpointTransaction,
} from "../../match/src/checkpoint-types.ts";

function entry(userId: number, points: number): MatchPaymentEntry {
  return {
    userId,
    agentId: 7,
    name: String(userId),
    attempt: 1,
    late: false,
    status: "playing",
    points,
    createdAt: 0,
    plan: {
      key: "original:" + userId,
      userId,
      agentId: 7,
      matchId: 9,
      gold: 100,
      service: 10,
      total: 110,
      currency: "CNY",
      ticketId: 0,
      ticketCount: 0,
    },
  };
}
function fixture() {
  const row: MatchCheckpointRow = { id: 9, state: 2, award_json: "[]" },
    state: MatchCheckpointState = {
      registrations: { 42: entry(42, 100), 43: entry(43, 100) },
      tables: [{ room_id: 91, players: [42, 43] }],
    };
  const requests: { operation: string; checkpoint?: MatchCheckpoint }[] = [],
    notices: number[] = [],
    flushes: unknown[] = [],
    drains: unknown[] = [];
  let locked = false,
    status: MatchCheckpointResponse = {
      ready: true,
      revision: 5,
      players: [
        { uid: 42, point: 200, openingPoint: 100, roomId: 91 },
        { uid: 43, point: 0, openingPoint: 100, roomId: 91 },
      ],
    };
  const advance: MatchCheckpointResponse = {
    finished: true,
    players: [{ uid: 42, point: 200, roomId: 91 }],
    tables: [{ room_id: 91, players: [42] }],
  };
  const withMatch: MatchCheckpointTransaction = async (_id, work) => {
    assert.equal(locked, false);
    locked = true;
    const nextRow = structuredClone(row),
      nextState = structuredClone(state);
    try {
      const result = await work(nextRow, nextState);
      for (const key of Object.keys(state))
        delete (state as unknown as Record<string, unknown>)[key];
      Object.assign(row, nextRow);
      Object.assign(state, nextState);
      return result;
    } finally {
      locked = false;
    }
  };
  const context: MatchCheckpointContext = {
    withMatch,
    runtime: {
      store: { getMatch: async () => row },
      tournamentTables: { status: async () => ({}), advance: async () => ({}) },
    },
    tableRequest: async (_id, operation, _row, checkpoint) => {
      assert.equal(locked, false);
      requests.push({ operation, checkpoint: structuredClone(checkpoint) });
      return operation === "status" ? status : advance;
    },
    notify() {
      notices.push(1);
    },
    flush: async (id) => {
      flushes.push(id);
    },
    drain: async (id) => {
      drains.push(id);
    },
    now: () => 1000,
    participant: isTournamentParticipant,
    tournamentEliminationOrder,
    entryPayments: (e) => (e ? [e, ...(e.reentries || [])] : []),
    paymentEntry(current, uid, key) {
      const e = current.registrations[uid];
      return e && [e, ...(e.reentries || [])].find((payment) => !key || payment.plan.key === key);
    },
    integrityFailure: (message) =>
      Object.assign(Error(message), { reason: "MATCH_INTEGRITY_FAILURE" }),
  };
  return {
    row,
    state,
    context,
    requests,
    notices,
    flushes,
    drains,
    advance,
    setStatus(value: MatchCheckpointResponse) {
      status = value;
    },
  };
}

test("checkpoint contracts constrain admission stacks and keep remote revisions unvalidated", () => {
  const verify = (checkpoint: MatchCheckpoint, context: MatchCheckpointContext): void => {
    // @ts-expect-error Confirmed admission stacks are numeric.
    checkpoint.admissions = [{ uid: 42, point: "100", key: "original" }];
    // @ts-expect-error The remote revision is not normalized or validated here.
    const revision: number = checkpoint.revision;
    // @ts-expect-error Checkpoint requests have finite control operations.
    void context.tableRequest(9, "pay", { id: 9 });
    void revision;
  };
  void verify;
  assert.equal(typeof processTournamentCheckpoint, "function");
});

test("real checkpoint replacement reuses persisted ranks and admission keys after a lost advance reply and admits the original revival once", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/tables.ts", import.meta.url)),
    ]),
    x = fixture();
  const revived = entry(44, 0);
  revived.status = "eliminated";
  revived.rank = 3;
  const payment = entry(44, 100);
  payment.status = "registered";
  payment.late = true;
  payment.reentry = true;
  payment.reentryNumber = 1;
  payment.plan.key = "original-revival";
  revived.reentries = [payment];
  x.state.registrations[44] = revived;
  x.advance.finished = false;
  x.advance.players!.push({ uid: 44, point: 100, roomId: 91 });
  x.advance.tables![0].players.push(44);
  let lost = true;
  const request = x.context.tableRequest;
  x.context.tableRequest = async (...args) => {
    const result = await request(...args);
    if (args[1] === "advance" && lost) {
      lost = false;
      throw Error("lost checkpoint reply");
    }
    return result;
  };
  try {
    hot.write(0);
    const old: typeof import("../../match/src/tables.ts") = await hot.load(0, 0);
    await assert.rejects(old.processTournamentCheckpoint(9, x.context), /lost checkpoint reply/);
    const checkpoint = structuredClone(x.state.checkpoint!);
    assert.equal(x.state.registrations[43].rank, 2);
    assert.equal(x.state.registrations[44].reentries![0].status, "registered");
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.processTournamentCheckpoint, next.processTournamentCheckpoint);
    await next.processTournamentCheckpoint(9, x.context);
    assert.deepEqual(
      x.requests.filter((item) => item.operation === "advance").map((item) => item.checkpoint),
      [checkpoint, checkpoint],
    );
    assert.equal(x.requests.filter((item) => item.operation === "status").length, 1);
    assert.equal(x.state.checkpoint, undefined);
    assert.equal(x.state.registrations[44].status, "playing");
    assert.equal(x.state.registrations[44].points, 100);
    assert.equal(x.state.registrations[44].reentries![0].status, "admitted");
    assert.equal(x.state.registrations[44].reentries![0].plan.key, "original-revival");
    assert.equal(x.state.registrations[43].rank, 3);
    assert.deepEqual(x.drains, [9]);
    x.setStatus({ ready: false });
    await old.processTournamentCheckpoint(9, x.context);
    assert.equal(x.requests.filter((item) => item.operation === "advance").length, 2);
    assert.equal(x.state.registrations[44].reentries!.length, 1);
  } finally {
    hot.close();
  }
});

test("an old in-flight advance reply cannot overwrite a newer persisted checkpoint revision after real module replacement", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/tables.ts", import.meta.url)),
    ]),
    x = fixture();
  x.state.checkpoint = { revision: 5, ranks: { 42: 1, 43: 2 } };
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const request = x.context.tableRequest;
  x.context.tableRequest = async (...args) => {
    const result = await request(...args);
    if (args[1] === "advance") {
      accepted();
      await gate;
    }
    return result;
  };
  try {
    hot.write(0);
    const old: typeof import("../../match/src/tables.ts") = await hot.load(0, 0),
      pending = old.processTournamentCheckpoint(9, x.context);
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.processTournamentCheckpoint, next.processTournamentCheckpoint);
    const newer: MatchCheckpoint = { revision: 6, ranks: { 42: 2, 43: 1 } };
    x.state.checkpoint = newer;
    release();
    await pending;
    assert.deepEqual(x.state.checkpoint, newer);
    assert.equal(x.row.state, 2);
    assert.equal(x.state.registrations[42].points, 100);
    assert.equal(x.state.registrations[43].status, "playing");
    assert.equal(x.notices.length, 0);
  } finally {
    release();
    hot.close();
  }
});

test("invalid settlement and assignment replies leave persisted checkpoints and rankings unchanged", async () => {
  for (const players of [
    [{ uid: 42, point: 100, roomId: 91 }],
    [
      { uid: 42, point: 101, roomId: 91 },
      { uid: 43, point: 100, roomId: 91 },
    ],
    [
      { uid: 42, point: 200, roomId: 91 },
      { uid: 43, point: 0, openingPoint: 0, roomId: 91 },
    ],
  ]) {
    const x = fixture();
    x.setStatus({ ready: true, revision: 5, players });
    const before = structuredClone(x.state);
    await assert.rejects(processTournamentCheckpoint(9, x.context));
    assert.deepEqual(x.state, before);
    assert.equal(
      x.requests.some((item) => item.operation === "advance"),
      false,
    );
  }
  for (const patch of [
    {
      players: [
        { uid: 42, point: 200, roomId: 91 },
        { uid: 42, point: 200, roomId: 91 },
      ],
    },
    { players: [{ uid: 42, point: 201, roomId: 91 }] },
    { players: [{ uid: 42, point: 200, roomId: 92 }] },
    { tables: [{ room_id: 91, players: [42, 42] }] },
    {
      tables: [
        { room_id: 91, players: [42] },
        { room_id: 91, players: [] },
      ],
    },
  ]) {
    const x = fixture();
    x.state.registrations[42].points = 200;
    x.state.registrations[43].status = "eliminated";
    x.state.registrations[43].points = 0;
    x.state.registrations[43].rank = 2;
    x.state.checkpoint = { revision: 5, ranks: { 42: 1, 43: 2 } };
    Object.assign(x.advance, patch);
    const before = structuredClone(x.state);
    await assert.rejects(processTournamentCheckpoint(9, x.context));
    assert.deepEqual(x.state, before);
    assert.equal(x.row.state, 2);
    assert.equal(x.drains.length, 0);
  }
});
