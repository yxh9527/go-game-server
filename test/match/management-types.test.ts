import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import * as helpers from "../../match/src/admin-match.ts";
import { voidTournament } from "../../match/src/tables.ts";
import { terminationRequest } from "../../match/src/termination-request.ts";
import type { MatchLifecycleRow, MatchLifecycleResponse } from "../../match/src/lifecycle-types.ts";
import type { MatchPaymentEntry } from "../../match/src/registration-types.ts";
import type {
  MatchManagementContext,
  MatchManagementState,
  MatchManagementTransaction,
  MatchManualPause,
} from "../../match/src/management-types.ts";

function fixture() {
  const entry = (uid: number): MatchPaymentEntry => ({
    userId: uid,
    agentId: 7,
    name: String(uid),
    attempt: 1,
    late: false,
    status: "playing",
    points: 100,
    createdAt: 0,
    plan: {
      key: "original:" + uid,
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
  const row: MatchLifecycleRow = { id: 9, agent_id: 7, state: 2 },
    state: MatchManagementState = {
      registrations: { 42: entry(42), 43: entry(43) },
      tables: [{ room_id: 91, players: [42, 43] }],
    };
  let locked = false,
    deleted = false;
  const events: string[] = [],
    refunds: string[] = [],
    commands: { paused: boolean; pauseVersion: number }[] = [];
  const withMatch: MatchManagementTransaction = async (_id, work) => {
    assert.equal(locked, false);
    locked = true;
    const r = structuredClone(row),
      s = structuredClone(state);
    try {
      const result = await work(r, s);
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(row, r);
      Object.assign(state, s);
      events.push("commit:" + row.state);
      return result;
    } finally {
      locked = false;
    }
  };
  const context = (module: typeof helpers): MatchManagementContext => {
    const ctx: MatchManagementContext = {
      withMatch,
      now: () => 1000,
      notify() {
        events.push("notify");
      },
      fail: (status, message) => Object.assign(Error(message), { status }),
      flush: async () => {
        assert.equal(locked, false);
        events.push("flush");
      },
      drain: async (id) => module.drainTournamentPayments(id, ctx),
      syncPause: async (id) => module.syncTournamentPause(id, ctx),
      runtime: {
        store: {
          getMatch: async () => row,
          deleteMatch: async () => {
            assert.equal(locked, false);
            deleted = true;
            return row;
          },
        },
        bus: {
          publish: async (channel, payload) => {
            events.push(channel + ":" + payload);
          },
        },
        tournamentTables: { pause: true },
      },
      tableRequest: async (_id, _op, _row, command): Promise<MatchLifecycleResponse> => {
        assert.equal(locked, false);
        commands.push(command);
        return { clock: { pauseRequested: command.paused, pauseVersion: command.pauseVersion } };
      },
      adminMatch: helpers.adminMatch,
      terminationRequest,
      authorized(r, user) {
        if (Number(r.agent_id) !== user.agentId)
          throw Object.assign(Error("foreign agent"), { status: 403 });
      },
      voidRunningMatch: (r, s, reason, message, termination) =>
        voidTournament(r, s, reason, message, termination, {
          now: () => 1000,
          notify() {
            events.push("void");
          },
        }),
      closeInvalidTables: async () => {
        assert.equal(locked, false);
        assert.equal(row.state, 4);
        state.tablesReleased = true;
        events.push("cleanup");
      },
      entryPayments: (e) => (e ? [e, ...(e.reentries || [])] : []),
      processEntry: async (_id, uid, key) => {
        assert.equal(locked, false);
        const e = state.registrations[uid];
        if (e?.plan.key === key && e.status === "refund_pending") {
          refunds.push(key);
          e.status = "refunded";
        }
        return e;
      },
    };
    return ctx;
  };
  return {
    row,
    state,
    events,
    refunds,
    commands,
    context,
    get deleted() {
      return deleted;
    },
  };
}

test("management contracts constrain pause versions and preserve unknown input validation", async () => {
  const verify = (pause: MatchManualPause): void => {
    // @ts-expect-error Acknowledgments refer to numeric command versions.
    pause.ackVersion = "1";
    // @ts-expect-error Durable pause state uses a boolean.
    pause.paused = "yes";
  };
  void verify;
  const x = fixture();
  await assert.rejects(
    helpers.setTournamentPause(9, "true", { agentId: 7, kind: "agent" }, x.context(helpers)),
  );
  assert.equal(x.state.manualPause, undefined);
});

test("real pause replacement retries its original version after a lost reply and preserves the original actor and one audit entry", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/admin-match.ts", import.meta.url)),
    ]),
    x = fixture();
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0),
      ctx = x.context(old),
      request = ctx.tableRequest;
    ctx.tableRequest = async (...args) => {
      const response = await request(...args);
      accepted();
      await gate;
      throw Object.assign(Error("pause reply lost"), { response });
    };
    const pending = old.setTournamentPause(
        9,
        true,
        { agentId: 7, kind: "agent", token: "private" } as { agentId: number; kind: string },
        ctx,
      ),
      rejected = assert.rejects(pending, /pause reply lost/);
    await started;
    hot.write(1);
    const next: typeof helpers = await hot.load(0, 1);
    assert.notEqual(old.setTournamentPause, next.setTournamentPause);
    release();
    await rejected;
    assert.equal(x.state.manualPause?.version, 1);
    assert.equal(x.state.manualPause?.ackVersion, undefined);
    await next.setTournamentPause(9, true, { agentId: 7, kind: "platform" }, x.context(next));
    assert.deepEqual(x.commands, [
      { paused: true, pauseVersion: 1 },
      { paused: true, pauseVersion: 1 },
    ]);
    assert.equal(x.state.pauseHistory?.length, 1);
    assert.equal(x.state.manualPause?.ackVersion, 1);
    assert.deepEqual(x.state.manualPause?.actor, { agentId: 7, kind: "agent" });
    assert.equal(JSON.stringify(x.state).includes("private"), false);
  } finally {
    release();
    hot.close();
  }
});

test("an old pending pause acknowledgment cannot overwrite a newer command after real helper replacement", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/admin-match.ts", import.meta.url)),
    ]),
    x = fixture();
  x.state.manualPause = { paused: true, version: 1, at: 1, actor: { agentId: 7, kind: "agent" } };
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0),
      ctx = x.context(old),
      request = ctx.tableRequest;
    ctx.tableRequest = async (...args) => {
      const response = await request(...args);
      accepted();
      await gate;
      return response;
    };
    const pending = old.syncTournamentPause(9, ctx);
    await started;
    hot.write(1);
    const next: typeof helpers = await hot.load(0, 1);
    assert.notEqual(old.syncTournamentPause, next.syncTournamentPause);
    x.state.manualPause = {
      paused: false,
      version: 2,
      at: 2,
      actor: { agentId: 7, kind: "platform" },
    };
    x.state.clock = { pauseRequested: false, pauseVersion: 2 };
    release();
    await pending;
    assert.equal(x.state.manualPause.version, 2);
    assert.equal(x.state.manualPause.ackVersion, undefined);
    assert.equal(x.state.clock.pauseVersion, 2);
    assert.equal(x.state.clock.pauseRequested, false);
  } finally {
    release();
    hot.close();
  }
});

test("real termination replacement preserves the original decision before cleanup and refunds and rejects a changed reason", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/admin-match.ts", import.meta.url)),
    ]),
    x = fixture();
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0),
      ctx = x.context(old);
    ctx.closeInvalidTables = async () => {
      assert.equal(x.row.state, 4);
      assert.equal(x.state.termination?.reason, "maintenance");
      throw Error("cleanup unavailable");
    };
    await assert.rejects(
      old.terminateTournament(
        9,
        { agentId: 7, kind: "agent", token: "private" },
        "maintenance",
        ctx,
      ),
      /cleanup unavailable/,
    );
    assert.equal(x.refunds.length, 0);
    assert.equal(x.row.state, 4);
    const audit = structuredClone(x.state.termination);
    hot.write(1);
    const next: typeof helpers = await hot.load(0, 1);
    assert.notEqual(old.terminateTournament, next.terminateTournament);
    const result = await next.terminateTournament(
      9,
      { agentId: 7, kind: "platform" },
      "maintenance",
      x.context(next),
    );
    assert.equal(result.refundsPending, 0);
    assert.equal(result.tableCleanupPending, false);
    assert.deepEqual(x.refunds, ["original:42", "original:43"]);
    assert.deepEqual(x.state.termination, audit);
    await next.terminateTournament(
      9,
      { agentId: 7, kind: "agent" },
      "maintenance",
      x.context(next),
    );
    assert.equal(x.refunds.length, 2);
    await assert.rejects(
      old.terminateTournament(9, { agentId: 7, kind: "agent" }, "changed reason", x.context(old)),
    );
    assert.deepEqual(x.state.termination, audit);
    assert.equal(JSON.stringify(audit).includes("private"), false);
    assert.ok(x.events.indexOf("commit:4") < x.events.indexOf("cleanup"));
  } finally {
    hot.close();
  }
});

test("cancel, archive and draft deletion retain their existing financial and state guards", async () => {
  const x = fixture(),
    ctx = x.context(helpers);
  await assert.rejects(helpers.cancelTournament(9, "cancel", ctx));
  assert.equal(x.row.state, 2);
  assert.equal(x.refunds.length, 0);
  x.row.state = 1;
  x.state.registrations[42].status = "registered";
  x.state.registrations[43].status = "pending";
  await helpers.cancelTournament(9, "before-start", ctx);
  await helpers.cancelTournament(9, "changed", ctx);
  assert.equal(x.state.cancelReason, "before-start");
  assert.deepEqual(x.refunds, ["original:42", "original:43"]);
  await helpers.archiveTournament(9, { agentId: 7, kind: "agent" }, ctx);
  const archive = structuredClone(x.state.archived);
  await helpers.archiveTournament(9, { agentId: 7, kind: "platform" }, ctx);
  assert.deepEqual(x.state.archived, archive);
  assert.equal(Object.keys(x.state.registrations).length, 2);
  await assert.rejects(helpers.removeTournamentDraft(9, ctx));
  assert.equal(x.deleted, false);
  x.row.state = 0;
  x.state.registrations = {};
  x.state.tables = [];
  x.state.prizes = [];
  assert.deepEqual(await helpers.removeTournamentDraft(9, ctx), { id: 9, deleted: true });
  assert.equal(x.deleted, true);
  assert.ok(x.events.some((event) => event.includes("match_delete")));
});
