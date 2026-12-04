import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createAdminMatchEvents } from "../fixtures/legacy-match-ui/admin-forms.ts";
import { createAdminSubmissions } from "../fixtures/legacy-match-ui/admin-submissions.ts";
import type {
  AdminMatchEventContext,
  AdminMatchEventElements,
  AdminMatchEventState,
} from "../fixtures/legacy-match-ui/admin-match-event-types.ts";
import type { AdminFieldData } from "../fixtures/legacy-match-ui/admin-field-types.ts";

function fixture() {
  const state: AdminMatchEventState = {
    blindEditorVersion: 1,
    blindId: 8,
    matchEditorVersion: 1,
    matchId: 9,
    serverOffset: 500,
  };
  let scope = 1,
    loads = 0,
    prevented = 0;
  const hidden: string[] = [],
    opened: AdminFieldData[] = [],
    locks = createAdminSubmissions(),
    pending: Promise<unknown>[] = [],
    requests: {
      path: string;
      method: string;
      body: Record<string, unknown>;
      resolve(value: unknown): void;
      reject(error: unknown): void;
    }[] = [];
  const form = (name: string) => ({
    classList: {
      add: (_class: string) => {
        hidden.push(name);
      },
      remove: (_class: string) => {},
    },
  });
  const elements = {
    blindEditor: form("blind"),
    matchEditor: form("match"),
    blindName: { value: "original name" },
    blindData: { value: JSON.stringify([{ min: 10, max: 20 }]) },
  };
  let changes: Record<string, unknown> = {
    championship_name: "changed",
    custom: { retained: true },
  };
  const stale = () => Object.assign(Error("stale editor event"), { staleAdminRequest: true });
  const context: AdminMatchEventContext = {
    state,
    el: (id) => (elements as unknown as AdminMatchEventElements)[id],
    adminRequests: {
      sync: () => scope,
      assertScope(expected) {
        if (expected !== scope) throw stale();
      },
      stale,
    },
    submitForm(form, work) {
      const task = locks.submit(form, work);
      if (task !== false) {
        task.catch(() => {});
        pending.push(task);
      }
      return task;
    },
    async editorRequest(check, path, method, body) {
      try {
        return await new Promise((resolve, reject) => {
          requests.push({ path, method, body, resolve, reject });
        });
      } finally {
        check();
      }
    },
    run: async (work) => work(),
    openMatch: async (row) => {
      opened.push(row);
    },
    readMatchFields: () => changes,
    load: async () => {
      loads++;
    },
  };
  return {
    state,
    context,
    elements,
    hidden,
    opened,
    locks,
    pending,
    requests,
    event: {
      preventDefault() {
        prevented++;
      },
    },
    changeIdentity() {
      scope++;
    },
    setChanges(value: typeof changes) {
      changes = value;
    },
    get loads() {
      return loads;
    },
    get prevented() {
      return prevented;
    },
  };
}

test("serialized new and close handlers retain original draft defaults, shifted server time and version counters", async () => {
  const x = fixture(),
    factory: typeof createAdminMatchEvents = vm.runInNewContext(
      "(" + createAdminMatchEvents.toString() + ")",
      { Date: { now: () => 1000 } },
    ),
    handlers = factory(x.context);
  handlers.newBlind();
  assert.equal(x.state.blindEditorVersion, 2);
  assert.equal(x.state.blindId, 0);
  assert.equal(x.elements.blindName.value, "");
  assert.deepEqual(JSON.parse(x.elements.blindData.value), [
    { level: 1, min: 10, max: 20, bet: 0, interval: 300, type: 1 },
    { level: 2, min: 20, max: 40, bet: 0, interval: 0, type: 1 },
  ]);
  await handlers.newMatch();
  assert.deepEqual(JSON.parse(JSON.stringify(x.opened[0])), {
    championship_name: "",
    state: 0,
    start_time: 3601500,
    init_point: 10000,
    min_player: 2,
    max_player: 100,
    register_gold: 0,
    service_gold: 0,
    small_blind: 10,
    big_blind: 20,
  });
  handlers.closeBlind();
  handlers.closeMatch();
  assert.equal(x.state.blindEditorVersion, 3);
  assert.equal(x.state.matchEditorVersion, 2);
  assert.deepEqual(x.hidden, ["blind", "match"]);
  const verify = (context: AdminMatchEventContext): void => {
    // @ts-expect-error Page version counters remain numeric.
    context.state.matchEditorVersion = "2";
    // @ts-expect-error Only original mutation methods are accepted here.
    void context.editorRequest(() => {}, "/matches", "DELETE", {});
    // @ts-expect-error Events must support the native preventDefault capability.
    handlers.submitBlind({});
  };
  void verify;
});

test("blind saves retain original name and parsed plan, keep the form lock, and allow an explicit retry after failure", async () => {
  const x = fixture(),
    handlers = createAdminMatchEvents(x.context);
  handlers.submitBlind(x.event);
  handlers.submitBlind(x.event);
  assert.equal(x.requests.length, 1);
  assert.equal(x.prevented, 2);
  assert.equal(x.locks.stats().pendingForms, 1);
  assert.equal(x.requests[0].path, "/blinds/8");
  assert.equal(x.requests[0].method, "PUT");
  assert.deepEqual(x.requests[0].body, { name: "original name", data: [{ min: 10, max: 20 }] });
  const failure = Error("original request failure");
  x.requests[0].reject(failure);
  await assert.rejects(x.pending[0], (error) => error === failure);
  assert.equal(x.loads, 0);
  assert.equal(x.hidden.length, 0);
  assert.equal(x.elements.blindName.value, "original name");
  assert.equal(x.locks.stats().pendingForms, 0);
  x.state.blindId = 0;
  handlers.submitBlind(x.event);
  assert.equal(x.requests[1].path, "/blinds");
  assert.equal(x.requests[1].method, "POST");
  x.requests[1].resolve({ id: 10 });
  await x.pending[1];
  assert.deepEqual(x.hidden, ["blind"]);
  assert.equal(x.loads, 1);
  x.elements.blindData.value = "malformed";
  handlers.submitBlind(x.event);
  await assert.rejects(x.pending[2]);
  assert.equal(x.requests.length, 2);
  assert.equal(x.locks.stats().pendingForms, 0);
});

test("a pending match save across real module replacement keeps the original form lock and cannot close a newer editor", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminMatchEvents(x.context);
    first.submitMatch(x.event);
    assert.equal(x.requests[0].path, "/matches/9");
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminMatchEvents, next.createAdminMatchEvents);
    const current = next.createAdminMatchEvents(x.context);
    current.closeMatch();
    x.state.matchId = 10;
    current.submitMatch(x.event);
    assert.equal(x.requests.length, 1);
    x.requests[0].resolve({ saved: true });
    await assert.rejects(x.pending[0], { staleAdminRequest: true });
    assert.deepEqual(x.hidden, ["match"]);
    assert.equal(x.loads, 0);
    current.submitMatch(x.event);
    assert.equal(x.requests[1].path, "/matches/10");
    x.requests[1].resolve({ saved: true });
    await x.pending[1];
    assert.equal(x.loads, 1);
    assert.equal(x.locks.stats().pendingForms, 0);
    assert.equal(x.requests.length, 2);
  } finally {
    hot.close();
  }
});

test("identity changes and close actions reject old responses while original match changes are forwarded without rewriting them", async () => {
  const x = fixture(),
    handlers = createAdminMatchEvents(x.context),
    changes = { championship_name: "only changed field", custom: { retained: true } };
  x.setChanges(changes);
  x.state.matchId = 0;
  handlers.submitMatch(x.event);
  assert.equal(x.requests[0].path, "/matches");
  assert.equal(x.requests[0].method, "POST");
  assert.equal(x.requests[0].body, changes);
  x.changeIdentity();
  x.requests[0].resolve({ saved: true });
  await assert.rejects(x.pending[0], { staleAdminRequest: true });
  assert.equal(x.hidden.length, 0);
  assert.equal(x.loads, 0);
  handlers.submitBlind(x.event);
  handlers.closeBlind();
  x.requests[1].resolve({ saved: true });
  await assert.rejects(x.pending[1], { staleAdminRequest: true });
  assert.deepEqual(x.hidden, ["blind"]);
  assert.equal(x.loads, 0);
  assert.equal(x.requests.length, 2);
});
