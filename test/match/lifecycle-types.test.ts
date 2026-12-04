import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import * as helpers from "../../match/src/tables.ts";
import type { MatchPaymentEntry } from "../../match/src/registration-types.ts";
import type {
  MatchLifecycleRow,
  MatchLifecycleState,
  MatchLifecycleRuntime,
  MatchLifecycleTransaction,
  MatchStartContext,
  MatchInvalidationContext,
  MatchCleanupContext,
  MatchTableRequestContext,
  MatchStartTables,
  MatchTableOperation,
} from "../../match/src/lifecycle-types.ts";

function fixture() {
  const entry = (uid: number): MatchPaymentEntry => ({
    userId: uid,
    agentId: 7,
    name: String(uid),
    attempt: 1,
    late: false,
    status: "registered",
    points: 100,
    createdAt: 0,
    receipt: { key: "paid:" + uid, paidGold: 100, paidService: 10, currency: "CNY" },
    plan: {
      key: "paid:" + uid,
      userId: uid,
      agentId: 7,
      matchId: 9,
      gold: 100,
      service: 10,
      total: 110,
      currency: "CNY",
      ticketId: 0,
      ticketCount: 0,
    },
  });
  const row: MatchLifecycleRow = { id: 9, state: 1, start_time: 0, min_player: 2 },
    state: MatchLifecycleState = { registrations: { 42: entry(42), 43: entry(43) } };
  let at = 0,
    locked = false;
  const logs: unknown[][] = [],
    timeline: string[] = [],
    refunds: string[] = [];
  const withMatch: MatchLifecycleTransaction = async (_id, work) => {
    assert.equal(locked, false);
    locked = true;
    const r = structuredClone(row),
      s = structuredClone(state);
    try {
      const result = await work(r, s);
      for (const key of Object.keys(state))
        delete (state as unknown as Record<string, unknown>)[key];
      Object.assign(row, r);
      Object.assign(state, s);
      timeline.push("commit:" + String(row.state));
      return result;
    } finally {
      locked = false;
    }
  };
  const runtime: MatchLifecycleRuntime = {
    store: { getMatch: async () => row },
    log: {
      error(...args) {
        logs.push(args);
      },
    },
    tournamentTables: {},
  };
  const contexts = (module: typeof helpers) => {
    const base = {
      runtime,
      withMatch,
      now: () => at,
      notify() {
        timeline.push("notify");
      },
    };
    const cleanup: MatchCleanupContext = { ...base };
    const closeInvalidTables = (id: unknown) => module.closeInvalidTournamentTables(id, cleanup);
    const voidRunningMatch: MatchStartContext["voidRunningMatch"] = (
      r,
      s,
      reason,
      message,
      termination,
    ) => module.voidTournament(r, s, reason, message, termination, base);
    const flush = async () => {
      assert.equal(locked, false);
      timeline.push("flush");
    };
    const drain = async () => {
      assert.equal(locked, false);
      timeline.push("drain");
      for (const e of Object.values(state.registrations))
        if (e.status === "refund_pending") {
          refunds.push(e.plan.key);
          e.status = "refunded";
        }
    };
    const invalidation: MatchInvalidationContext = {
      ...base,
      voidRunningMatch,
      flush,
      closeInvalidTables,
      drain,
    };
    const invalidate: MatchTableRequestContext["invalidate"] = (id, reason, error) =>
      module.invalidateTournament(id, reason, error, invalidation);
    const start: MatchStartContext = {
      ...base,
      voidRunningMatch,
      drain,
      closeInvalidTables,
      active: (e) => ["registered", "playing"].includes(e.status),
      fail: (status, message) => Object.assign(Error(message), { status }),
    };
    const request: MatchTableRequestContext = { ...base, invalidate, failureTimeout: 1000 };
    return { start, cleanup, invalidation, request };
  };
  return {
    row,
    state,
    runtime,
    logs,
    timeline,
    refunds,
    contexts,
    setTime(value: number) {
      at = value;
    },
    isLocked: () => locked,
  };
}

test("lifecycle contracts constrain owner operations and keep raw failure metadata unknown", () => {
  const verify = (state: MatchLifecycleState, tables: MatchStartTables): void => {
    // @ts-expect-error Process ownership uses an instance identifier.
    state.gameServerProcessId = 42;
    // @ts-expect-error Start placements contain numeric player IDs.
    tables[0].players = ["42"];
    // @ts-expect-error Only original control operations are routed here.
    const operation: MatchTableOperation = "award";
    void operation;
  };
  void verify;
  assert.equal(typeof helpers.startTournament, "function");
});

test("start retains original table ownership and the request router calls the actual table receiver with the saved instance", async () => {
  const x = fixture();
  let starts = 0,
    releases = 0;
  const placements = Object.assign([{ room_id: 91, players: [42, 43] }], {
    gameServerId: "instance-a",
    processId: "process-a",
  });
  x.runtime.tournamentTables = {
    async start() {
      starts++;
      assert.equal(x.isLocked(), true);
      return placements;
    },
    async release() {
      releases++;
    },
    async status(row, ...args) {
      assert.equal(this, x.runtime.tournamentTables);
      assert.equal(row, x.row);
      assert.deepEqual(args, ["instance-a"]);
      return { gameServerId: "instance-a", processId: "process-a", ready: false };
    },
  };
  await helpers.startTournament(9, x.contexts(helpers).start);
  assert.equal(x.row.state, 2);
  assert.equal(x.state.gameServerInstanceId, "instance-a");
  assert.equal(x.state.gameServerProcessId, "process-a");
  assert.ok(
    Object.values(x.state.registrations).every((e) => e.status === "playing" && e.roomId === 91),
  );
  await helpers.startTournament(9, x.contexts(helpers).start);
  assert.equal(starts, 1);
  assert.equal(releases, 2);
  const result = await helpers.requestTournamentTable(
    9,
    "status",
    x.row,
    [],
    x.contexts(helpers).request,
  );
  assert.equal(result?.processId, "process-a");
  assert.equal(x.refunds.length, 0);
});

test("partial start failure across real module replacement commits void before cleanup and refunds original fees without restarting", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/tables.ts", import.meta.url)),
    ]),
    x = fixture();
  let release!: () => void,
    accepted!: () => void,
    starts = 0,
    cleanups = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const error = Object.assign(Error("partially allocated table"), { stack: "original-stack" });
  x.runtime.tournamentTables = {
    async start() {
      starts++;
      accepted();
      await gate;
      throw error;
    },
    async invalidate() {
      assert.equal(x.isLocked(), false);
      assert.equal(x.row.state, 4);
      assert.equal(x.state.invalidated?.reason, "GAME_START_FAILED");
      if (++cleanups === 1) throw Error("cleanup reply lost");
      return { invalidated: true, released: true };
    },
  };
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0),
      pending = old.startTournament(9, x.contexts(old).start);
    await started;
    hot.write(1);
    const next: typeof helpers = await hot.load(0, 1);
    assert.notEqual(old.startTournament, next.startTournament);
    release();
    await pending;
    assert.equal(x.row.state, 4);
    assert.equal(x.state.invalidated?.message, error.message);
    assert.deepEqual(x.refunds, ["paid:42", "paid:43"]);
    assert.equal(x.state.tablesReleased, false);
    await next.closeInvalidTournamentTables(9, x.contexts(next).cleanup);
    await next.startTournament(9, x.contexts(next).start);
    assert.equal(starts, 1);
    assert.equal(cleanups, 2);
    assert.equal(x.state.tablesReleased, true);
    assert.equal(x.refunds.length, 2);
    assert.ok(x.logs.some((args) => String(args[1]).includes("original-stack")));
    assert.ok(x.timeline.indexOf("commit:4") < x.timeline.indexOf("drain"));
  } finally {
    release();
    hot.close();
  }
});

test("unreachable-instance history survives real router replacement and voids only after both original time and count thresholds", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/tables.ts", import.meta.url)),
    ]),
    x = fixture();
  x.row.state = 2;
  x.state.gameServerInstanceId = "instance-a";
  const error = Object.assign(Error("original timeout"), { status: 503 });
  x.runtime.tournamentTables = {
    status: async () => {
      throw error;
    },
  };
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0);
    await assert.rejects(
      old.requestTournamentTable(9, "status", x.row, [], x.contexts(old).request),
      (caught) => caught === error,
    );
    assert.equal(x.state.gameServerFailure?.firstSeen, 0);
    assert.equal(x.state.gameServerFailure?.count, 1);
    hot.write(1);
    const next: typeof helpers = await hot.load(0, 1);
    x.setTime(999);
    await assert.rejects(
      next.requestTournamentTable(9, "status", x.row, [], x.contexts(next).request),
      (caught) => caught === error,
    );
    assert.equal(x.row.state, 2);
    assert.equal(x.state.gameServerFailure?.count, 2);
    x.setTime(1000);
    assert.equal(
      await next.requestTournamentTable(9, "status", x.row, [], x.contexts(next).request),
      null,
    );
    assert.equal(x.row.state, 4);
    assert.equal(x.state.invalidated?.reason, "GAME_SERVER_UNREACHABLE");
    assert.equal(x.state.gameServerFailure?.firstSeen, 0);
    assert.deepEqual(x.refunds, ["paid:42", "paid:43"]);
  } finally {
    hot.close();
  }
});

test("void preserves original diagnostics and financial plans, cancels only unpaid prizes and cannot replace its first decision", () => {
  const x = fixture();
  x.row.state = 2;
  x.state.gameServerProcessId = "original-process";
  x.state.tables = [{ room_id: 91, players: [42, 43] }];
  x.state.checkpoint = { revision: "original-revision", ranks: { 42: 1, 43: 2 } };
  const payment = structuredClone(x.state.registrations[42]);
  payment.status = "admitted";
  payment.reentry = true;
  x.state.registrations[42].reentries = [payment];
  x.state.registrations[42].rank = 1;
  const plan = {
    key: "prize",
    userId: 42,
    agentId: 7,
    matchId: 9,
    kind: "money",
    amount: 10,
    currency: "CNY",
    ticketId: 0,
  };
  x.state.prizes = [
    { status: "paid", plan, receipt: { key: "prize" } },
    { status: "pending", plan: { ...plan, key: "unpaid" } },
  ];
  const tables = x.state.tables,
    checkpoint = x.state.checkpoint,
    entryPlan = x.state.registrations[42].plan;
  assert.equal(
    helpers.voidTournament(
      x.row,
      x.state,
      "GAME_STATE_LOST",
      "first fault",
      undefined,
      x.contexts(helpers).start,
    ),
    true,
  );
  assert.equal(x.state.invalidated?.checkpoint, checkpoint);
  assert.deepEqual(x.state.invalidated?.tables, tables);
  assert.notEqual(x.state.invalidated?.tables, tables);
  assert.equal(x.state.registrations[42].plan, entryPlan);
  assert.equal(x.state.registrations[42].invalidRank, 1);
  assert.equal(payment.status, "refund_pending");
  assert.deepEqual(
    x.state.prizes.map((prize) => prize.status),
    ["paid", "cancelled"],
  );
  assert.equal(x.state.prizes[0].plan, plan);
  assert.equal(
    helpers.voidTournament(
      x.row,
      x.state,
      "OTHER",
      "second fault",
      undefined,
      x.contexts(helpers).start,
    ),
    false,
  );
  assert.equal(x.state.invalidated?.reason, "GAME_STATE_LOST");
});
