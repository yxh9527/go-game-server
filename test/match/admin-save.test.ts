import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import {
  createAdminFields,
  createAdminOperationSubmissions,
} from "../fixtures/legacy-match-ui/admin-forms.ts";
import { createAdminSubmissions } from "../fixtures/legacy-match-ui/admin-submissions.ts";
import type { AdminFieldContext } from "../fixtures/legacy-match-ui/admin-field-types.ts";
import type {
  AdminOperationSaveContext,
  AdminSaveElements,
} from "../fixtures/legacy-match-ui/admin-save-types.ts";
import type { AdminIssueRequest } from "../fixtures/legacy-match-ui/admin-operation-types.ts";

function fixture() {
  const state = {
    operationEditorVersion: 1,
    operationId: 9,
    issueRequest: null as AdminIssueRequest | null,
  };
  let scope = 1,
    refreshes = 0,
    prevented = 0;
  const notices: string[] = [],
    hidden: string[] = [],
    locks = createAdminSubmissions(),
    pending: Promise<unknown>[] = [],
    requests: {
      path: string;
      method: string;
      body: Record<string, unknown>;
      resolve(value: unknown): void;
      reject(error: unknown): void;
    }[] = [];
  const elements = {
    operationEditor: {
      classList: {
        add: (name: string) => {
          hidden.push(name);
        },
      },
    },
    operationData: { value: "{}" },
    operationKind: { value: "tickets" },
    operationFields: { querySelectorAll: () => [] },
    scheduleMatchFields: { querySelectorAll: () => [] },
  };
  const fields = createAdminFields({
      document: {} as AdminFieldContext["document"],
      getMetadata: () => ({}),
    }),
    stale = () => Object.assign(Error("stale save"), { staleAdminRequest: true });
  const context: AdminOperationSaveContext = {
    state,
    adminRequests: {
      sync: () => scope,
      assertScope(expected) {
        if (expected !== scope) throw stale();
      },
      stale,
    },
    el: (id) => (elements as unknown as AdminSaveElements)[id],
    mergeFields: fields.mergeFields,
    cleanMatch: fields.cleanMatch,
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
    loadOperations: async () => {
      refreshes++;
    },
    notice: (message) => {
      notices.push(message);
    },
  };
  return {
    state,
    context,
    elements,
    requests,
    pending,
    locks,
    notices,
    hidden,
    event: {
      preventDefault() {
        prevented++;
      },
    },
    changeIdentity() {
      scope++;
    },
    get refreshes() {
      return refreshes;
    },
    get prevented() {
      return prevented;
    },
  };
}

test("configuration submissions preserve routing, remove runtime fields and use the original form lock until the explicit save completes", async () => {
  const x = fixture(),
    handlers = createAdminOperationSubmissions(x.context);
  x.elements.operationKind.value = "schedules";
  const input = {
    id: 9,
    agent_id: 7,
    create_time: 1,
    update_time: 2,
    schedule_kind: "once",
    match: {
      id: 8,
      agent_id: 7,
      state: 1,
      start_time: 123,
      create_time: 1,
      update_time: 2,
      current_player: 3,
      current_live_player: 2,
      tournament_clock: {},
      admin: {},
      init_point: 100,
      custom: { retained: true },
    },
  };
  x.elements.operationData.value = JSON.stringify(input);
  handlers.submitOperation(x.event);
  handlers.submitOperation(x.event);
  assert.equal(x.requests.length, 1);
  assert.equal(x.locks.stats().pendingForms, 1);
  assert.equal(x.prevented, 2);
  assert.equal(x.requests[0].path, "/schedules/9");
  assert.equal(x.requests[0].method, "PUT");
  assert.deepEqual(x.requests[0].body, {
    schedule_kind: "once",
    match: { init_point: 100, custom: { retained: true } },
  });
  assert.equal(input.match.state, 1);
  x.requests[0].resolve({ saved: true });
  await x.pending[0];
  assert.equal(x.locks.stats().pendingForms, 0);
  assert.deepEqual(x.hidden, ["hide"]);
  assert.equal(x.refreshes, 1);
  assert.deepEqual(x.notices, ["已保存"]);
  x.state.operationId = 0;
  x.elements.operationKind.value = "ticket-rates";
  x.elements.operationData.value = JSON.stringify({
    id: 99,
    currency: "EUR",
    rate: "123.45678901",
  });
  handlers.submitOperation(x.event);
  assert.equal(x.requests[1].path, "/ticket-rates");
  assert.equal(x.requests[1].method, "PUT");
  assert.equal(x.requests[1].body.rate, "123.45678901");
  x.requests[1].resolve({});
  await x.pending[1];
});

test("failed issuance retains the original request key for an explicit retry and does not hide, refresh or retry automatically", async () => {
  const x = fixture(),
    handlers = createAdminOperationSubmissions(x.context),
    original = { id: 5, count: 2, userId: 42, requestId: "ticket:original" };
  x.state.issueRequest = original;
  handlers.submitOperation(x.event);
  const error = Error("lost issuance reply");
  x.requests[0].reject(error);
  await assert.rejects(x.pending[0], (caught) => caught === error);
  assert.equal(x.state.issueRequest, original);
  assert.equal(x.requests.length, 1);
  assert.equal(x.refreshes, 0);
  assert.equal(x.hidden.length, 0);
  assert.equal(x.locks.stats().pendingForms, 0);
  handlers.submitOperation(x.event);
  assert.equal(x.requests.length, 2);
  assert.deepEqual(x.requests[1].body, original);
  assert.equal(x.requests[1].path, "/tickets/5/issue");
  assert.equal(x.requests[1].method, "POST");
  x.requests[1].resolve({ replayed: true });
  await x.pending[1];
  assert.equal(x.state.issueRequest, null);
  assert.equal(x.refreshes, 1);
  assert.deepEqual(x.notices, ["门票已发放"]);
});

test("an accepted old save crossing real module replacement cannot close or overwrite the newer editor or issuance key", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminOperationSubmissions(x.context);
    x.state.issueRequest = { id: 5, count: 1, userId: 42, requestId: "ticket:old" };
    first.submitOperation(x.event);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminOperationSubmissions, next.createAdminOperationSubmissions);
    const current = next.createAdminOperationSubmissions(x.context);
    x.state.operationEditorVersion++;
    const replacement = { id: 6, count: 2, userId: 43, requestId: "ticket:new" };
    x.state.issueRequest = replacement;
    current.submitOperation(x.event);
    assert.equal(x.requests.length, 1, "the same form retains its original in-flight lock");
    x.requests[0].resolve({ issued: 1 });
    await assert.rejects(x.pending[0], { staleAdminRequest: true });
    assert.equal(x.state.issueRequest, replacement);
    assert.equal(x.hidden.length, 0);
    assert.equal(x.refreshes, 0);
    current.submitOperation(x.event);
    assert.equal(x.requests[1].path, "/tickets/6/issue");
    x.requests[1].resolve({ issued: 2 });
    await x.pending[1];
    assert.equal(x.state.issueRequest, null);
    assert.equal(x.refreshes, 1);
  } finally {
    hot.close();
  }
});

test("serialized save handlers reject stale identity and malformed JSON before altering the current UI", async () => {
  const x = fixture(),
    factory: typeof createAdminOperationSubmissions = vm.runInNewContext(
      "(" + createAdminOperationSubmissions.toString() + ")",
    ),
    handlers = factory(x.context);
  x.elements.operationData.value = JSON.stringify({ name: "new ticket", num: 10 });
  x.state.operationId = 0;
  handlers.submitOperation(x.event);
  assert.equal(x.requests[0].path, "/tickets");
  assert.equal(x.requests[0].method, "POST");
  x.changeIdentity();
  x.requests[0].resolve({ id: 5 });
  await assert.rejects(x.pending[0], { staleAdminRequest: true });
  assert.equal(x.hidden.length, 0);
  assert.equal(x.refreshes, 0);
  assert.equal(x.notices.length, 0);
  x.elements.operationData.value = "invalid json";
  handlers.submitOperation(x.event);
  await assert.rejects(x.pending[1]);
  assert.equal(x.requests.length, 1);
  assert.equal(x.locks.stats().pendingForms, 0);
  const verify = (context: AdminOperationSaveContext): void => {
    // @ts-expect-error Save requests use the original mutation methods.
    void context.editorRequest(() => {}, "/tickets", "GET", {});
    // @ts-expect-error Form state is an HTML container with the original capabilities.
    context.submitForm({}, async () => {});
  };
  void verify;
});
