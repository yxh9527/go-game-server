import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import * as helpers from "../../match/src/schedule.ts";
import { createMemoryStore } from "../../cache/rpc/store.ts";
import { createDevTournamentStore } from "../../cache/match/store.ts";
import { createMatchService } from "../../match/src/services/match.ts";
import { tournamentSnapshot } from "../../shared/tournament-snapshot.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type {
  MatchOrchestrationRepository,
  MatchOrchestrationTransaction,
  MatchOrchestrationState,
  MatchScheduleDraft,
  MatchSaveScheduleContext,
  MatchTickContext,
} from "../../match/src/orchestration-types.ts";

async function fixture() {
  const at = Date.UTC(2026, 11, 3, 2),
    base = createMemoryStore(),
    messages: string[] = [],
    errors: unknown[][] = [];
  const runtime: GameRuntime = {
    env: "dev",
    hotVersion: "orchestration",
    store: base,
    clock: () => at,
    bus: {
      publish: async (_channel: string, message: string) => {
        messages.push(message);
      },
    },
    log: {
      error(...args) {
        errors.push(args);
      },
    },
  };
  const repo = createDevTournamentStore(runtime) as unknown as MatchOrchestrationRepository,
    matches = await createMatchService(runtime);
  const fail = (status: number, message: string) => Object.assign(Error(message), { status });
  const context = (module: typeof helpers) => {
    const withMatch: MatchOrchestrationTransaction = (id, work) =>
      module.runMatchTransaction(id, work, { repo, fail });
    const notify: MatchTickContext["notify"] = (row, state) =>
      module.notifyTournament(row, state, { tournamentSnapshot });
    const flush = (id: unknown) =>
      module.flushTournamentOutbox(id, {
        withMatch,
        runtime: runtime as unknown as Parameters<
          typeof module.flushTournamentOutbox
        >[1]["runtime"],
      });
    const noWork = async () => {};
    const tick: MatchTickContext = {
      repo,
      runtime: {
        store: base as unknown as MatchTickContext["runtime"]["store"],
        log: {
          error(...args) {
            errors.push(args);
          },
        },
      },
      now: () => at,
      scheduleSlot: module.scheduleSlot,
      withMatch,
      notify,
      flush,
      start: noWork,
      syncPause: noWork,
      poll: noWork,
      drain: noWork,
      awards: noWork,
      closeInvalidTables: noWork,
      invalidate: async () => true,
    };
    const save: MatchSaveScheduleContext = {
      repo,
      matches,
      now: () => at,
      scheduleSlot: module.scheduleSlot,
      fail,
      amount(value, name) {
        const n = Number(value ?? 0);
        if (!Number.isSafeInteger(n) || n < 0) throw fail(400, name);
        return n;
      },
    };
    return { withMatch, notify, flush, tick, save };
  };
  return { at, base, runtime, repo, matches, messages, errors, context, fail };
}

test("orchestration contracts retain concrete transaction results and validate IDs before entering storage", async () => {
  const x = await fixture(),
    row = await x.matches.create({
      agent_id: 7,
      state: 1,
      start_time: x.at + 60000,
      init_point: 100,
      min_player: 2,
    });
  const ctx = x.context(helpers),
    value: { accepted: number } | null = await ctx.withMatch(row.id, () => ({ accepted: 1 }));
  assert.deepEqual(value, { accepted: 1 });
  assert.equal(await ctx.withMatch(row.id, () => null), null);
  assert.equal(await ctx.withMatch(row.id, () => undefined), undefined);
  const original = Error("original callback error");
  await assert.rejects(
    ctx.withMatch(row.id, () => {
      throw original;
    }),
    (error) => error === original,
  );
  await assert.rejects(
    ctx.withMatch(999999, () => assert.fail("absent match must skip work")),
    (error: { status?: number }) => error.status === 404,
  );
  for (const id of [0, -1, "invalid", 1.5])
    await assert.rejects(
      ctx.withMatch(id, () => assert.fail("invalid IDs must skip work")),
      (error: { status?: number }) => error.status === 400,
    );
  const verify = (state: MatchOrchestrationState, schedule: MatchScheduleDraft): void => {
    // @ts-expect-error Outbox envelopes retain serialized data strings.
    state.outbox.push({ id: 1, event: "match_snapshot", data: {} });
    // @ts-expect-error Scheduled start times use the original numeric conversion.
    schedule.start_time = "tomorrow";
  };
  void verify;
});

test("real scheduler replacement retains occurrence identity and original repository queues while stale and foreign schedule updates are rejected", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/schedule.ts", import.meta.url)),
    ]),
    x = await fixture();
  const body = {
    agent_id: 7,
    schedule_kind: "once",
    start_time: x.at + 60000,
    match: { init_point: 100, min_player: 2, max_player: 9 },
  };
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0),
      schedule = await old.saveTournamentSchedule(0, body, x.context(old).save),
      memory = x.runtime.tournamentMemory,
      initial = await x.base.listMatches();
    await old.tickTournaments(x.context(old).tick);
    const before = await x.base.listMatches();
    assert.equal(before.length, initial.length + 1);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.tickTournaments, next.tickTournaments);
    await Promise.all([
      old.tickTournaments(x.context(old).tick),
      next.tickTournaments(x.context(next).tick),
    ]);
    assert.equal(x.runtime.tournamentMemory, memory);
    assert.deepEqual(
      (await x.base.listMatches()).map((row) => row.id),
      before.map((row) => row.id),
    );
    await assert.rejects(
      next.saveTournamentSchedule(schedule.id, { ...body, agent_id: 8 }, x.context(next).save),
    );
    const changed = await next.saveTournamentSchedule(
      schedule.id,
      { ...body, start_time: x.at + 120000 },
      x.context(next).save,
    );
    assert.equal(changed.agent_id, 7);
    const stale = await x.repo.ensureOccurrence(
      schedule,
      { key: "stale-slot", startTime: x.at + 60000 },
      { agent_id: 7, state: 1, start_time: x.at + 60000 },
    );
    assert.equal(stale, null);
    assert.equal((await x.base.listMatches()).length, before.length);
    assert.equal(x.errors.length, 0);
  } finally {
    hot.close();
  }
});

test("real transaction replacement retains pending writes and ordered callbacks on the original development repository", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/schedule.ts", import.meta.url)),
    ]),
    x = await fixture(),
    row = await x.matches.create({
      agent_id: 7,
      state: 1,
      start_time: x.at + 60000,
      init_point: 100,
      min_player: 2,
    });
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  const calls: string[] = [];
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0),
      pending = x.context(old).withMatch(row.id, async (_row, state) => {
        calls.push("old");
        accepted();
        await gate;
        state.seq = 10;
        return { seq: state.seq };
      });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1),
      queued = x.context(next).withMatch(row.id, (_row, state) => {
        calls.push("next");
        state.seq = (state.seq || 0) + 1;
        return { seq: state.seq };
      });
    await Promise.resolve();
    assert.deepEqual(calls, ["old"]);
    release();
    assert.deepEqual(await pending, { seq: 10 });
    assert.deepEqual(await queued, { seq: 11 });
    assert.deepEqual(calls, ["old", "next"]);
    assert.equal((await x.repo.readMatch(row.id))?.state.seq, 11);
  } finally {
    release();
    hot.close();
  }
});

test("outbox failures retain the original envelope across real helper replacement and new full snapshots supersede only old snapshots", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/schedule.ts", import.meta.url)),
    ]),
    x = await fixture(),
    row = await x.matches.create({
      agent_id: 7,
      state: 1,
      start_time: x.at + 60000,
      init_point: 100,
      min_player: 2,
    });
  const original = { id: 1, event: "other-event", data: "original-payload" };
  const failure = Error("original publish failure");
  try {
    hot.write(0);
    const old: typeof helpers = await hot.load(0, 0);
    await x.context(old).withMatch(row.id, (_r, state) => {
      state.outbox = [original];
    });
    x.runtime.bus.publish = async () => {
      throw failure;
    };
    await assert.rejects(x.context(old).flush(row.id), (error) => error === failure);
    assert.deepEqual((await x.repo.readMatch(row.id))?.state.outbox, [original]);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.flushTournamentOutbox, next.flushTournamentOutbox);
    const sent: string[] = [];
    x.runtime.bus.publish = async (channel: string, payload: string) => {
      assert.equal(channel, "match");
      sent.push(payload);
    };
    await x.context(next).flush(row.id);
    assert.deepEqual(sent, [JSON.stringify({ event: original.event, data: original.data })]);
    assert.deepEqual((await x.repo.readMatch(row.id))?.state.outbox, []);
    await x.context(next).withMatch(row.id, (r, state) => {
      state.outbox = [original, { id: 2, event: "match_snapshot", data: "old-snapshot" }];
      state.seq = 2;
      x.context(next).notify(r, state);
    });
    const saved = (await x.repo.readMatch(row.id))!;
    assert.equal(saved.state.seq, 3);
    assert.equal(saved.state.outbox.length, 2);
    assert.deepEqual(saved.state.outbox[0], original);
    assert.equal(saved.state.outbox[1].id, 3);
    assert.equal(JSON.parse(saved.state.outbox[1].data).sequence, 3);
  } finally {
    hot.close();
  }
});
