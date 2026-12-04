import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createMemoryStore } from "../../cache/rpc/store.ts";
import { createDevTournamentStore } from "../../cache/match/store.ts";
import { tournamentStore } from "../../shared/rpc/tournaments.ts";
import { historyFixture } from "../fixtures/hot-history.mts";
import type { GameRuntime } from "../../shared/types.ts";
import type { DevelopmentTournamentMemory } from "../../cache/match/store-types.ts";

function fixture() {
  const runtime: GameRuntime & { tournamentMemory?: DevelopmentTournamentMemory } = {
    env: "dev",
    store: createMemoryStore(),
  };
  return { runtime, repo: createDevTournamentStore(runtime) };
}

test("real old and new development repositories keep the original queue and state while an accepted callback is pending", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../cache/match/store.ts", import.meta.url)),
    ]),
    f = fixture();
  let release!: () => void,
    notify!: () => void,
    secondStarted = false;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      notify = resolve;
    });
  try {
    hot.write(0);
    const old: typeof import("../../cache/match/store.ts") = await hot.load(0, 0),
      first = old.createDevTournamentStore(f.runtime);
    const row = await f.runtime.store.insertMatch({ state: 1 });
    const memory = f.runtime.tournamentMemory!,
      docs = memory.docs,
      schedules = memory.schedules,
      occurrences = memory.occurrences;
    const accepted = first.withMatch(row.id, async (document) => {
      notify();
      await gate;
      document.row.state = 2;
      document.state.outbox.push({ event: "accepted" });
      return { original: true };
    });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1),
      current = next.createDevTournamentStore(f.runtime);
    assert.notEqual(old.createDevTournamentStore, next.createDevTournamentStore);
    const queued = current.withMatch(row.id, (document) => {
      secondStarted = true;
      assert.equal(document.row.state, 2);
      assert.equal(document.state.outbox.length, 1);
      document.state.outbox.push({ event: "second" });
      return "second-result";
    });
    assert.equal(secondStarted, false);
    assert.equal(f.runtime.tournamentMemory, memory);
    assert.equal(memory.docs, docs);
    assert.equal(memory.schedules, schedules);
    assert.equal(memory.occurrences, occurrences);
    release();
    assert.deepEqual(await accepted, { original: true });
    assert.equal(await queued, "second-result");
    const read = (await first.readMatch(row.id))!;
    assert.equal(read.state.outbox.length, 2);
    read.state.outbox.push({ event: "external" });
    read.row.state = 99;
    assert.equal((await current.readMatch(row.id))!.row.state, 2);
    assert.equal(docs.get(row.id)!.outbox.length, 2);
  } finally {
    release?.();
    hot.close();
  }
});

test("failed callbacks release the original queue without saving changes and missing matches skip work", async () => {
  const f = fixture(),
    row = await f.runtime.store.insertMatch({ state: 1 }),
    error = Error("callback failed");
  await assert.rejects(
    f.repo.withMatch(row.id, (document) => {
      document.row.state = 4;
      document.state.outbox.push("not-saved");
      throw error;
    }),
    (caught) => caught === error,
  );
  assert.equal((await f.runtime.store.getMatch(row.id)).state, 1);
  assert.equal(f.runtime.tournamentMemory!.docs.has(row.id), false);
  assert.equal(await f.repo.withMatch(-999, () => assert.fail("missing callback ran")), null);
  const result = await f.repo.withMatch(row.id, (document) => {
    document.row.state = 2;
    return { saved: [1] };
  });
  result!.saved.push(2);
  assert.equal((await f.repo.readMatch(row.id))!.row.state, 2);
  const selected = tournamentStore(f.runtime);
  assert.equal(await selected.withMatch(row.id, () => "same-owner"), "same-owner");
  await f.runtime.tournamentMemory!.queue;
});

test("concurrent schedule occurrences create one match and preserve ownership, stale-snapshot and enabled checks", async () => {
  const f = fixture();
  let inserts = 0;
  const original = f.runtime.store.insertMatch.bind(f.runtime.store);
  f.runtime.store.insertMatch = async (row) => {
    inserts++;
    return original(row);
  };
  const schedule = await f.repo.saveSchedule(0, {
    agent_id: 7,
    enabled: true,
    payload: "original",
    schedule_kind: "daily",
    timezone: "Asia/Shanghai",
    daily_time: "12:00",
    start_time: 1000,
  });
  const slot = { key: "one-day", startTime: 2000 },
    row = { agent_id: 7, state: 1 };
  const matches = await Promise.all(
    Array.from({ length: 8 }, () => f.repo.ensureOccurrence(schedule, slot, row)),
  );
  assert.equal(inserts, 1);
  assert.ok(matches.every((match) => match!.id === matches[0]!.id));
  assert.equal(f.runtime.tournamentMemory!.occurrences.size, 1);
  await assert.rejects(f.repo.saveSchedule(schedule.id, { ...schedule, agent_id: 8 }), {
    status: 403,
  });
  await assert.rejects(f.repo.saveSchedule(999, { agent_id: 7 }), /schedule not found/);
  const changed = await f.repo.saveSchedule(schedule.id, { ...schedule, payload: "changed" });
  assert.equal(await f.repo.ensureOccurrence(schedule, { key: "stale" }, row), null);
  const listed = await f.repo.listSchedules();
  listed[0].payload = "external";
  assert.equal((await f.repo.listSchedules())[0].payload, "changed");
  await f.repo.saveSchedule(changed.id, { ...changed, enabled: false });
  assert.equal(await f.repo.ensureOccurrence(changed, { key: "disabled" }, row), null);
  assert.equal(inserts, 1);
});
