import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import {
  createAdminNavigation,
  createAdminMatchEditor,
} from "../fixtures/legacy-match-ui/admin-forms.ts";
import { createAdminRequests } from "../fixtures/legacy-match-ui/admin-requests.ts";
import { createAdminRefresh } from "../fixtures/legacy-match-ui/admin-refresh.ts";
import type {
  AdminNavigationContext,
  AdminNavigationState,
  AdminNavigationElements,
} from "../fixtures/legacy-match-ui/admin-navigation-types.ts";
import type {
  AdminRequestsOptions,
  AdminResponse,
} from "../fixtures/legacy-match-ui/admin-client-types.ts";

function fixture() {
  const state: AdminNavigationState = {
    tab: "matches",
    matches: [{ id: 1 }],
    blinds: [{ id: 2 }],
    matchId: 1,
    blindId: 2,
    serverOffset: 3,
    originalMatch: { id: 1 },
    operations: [{ id: 4 }],
    operationId: 4,
    originalOperation: { id: 4 },
    metadata: { tickets: [{ id: 5 }], blinds: [{ id: 6 }], awards: [{ id: 7 }] },
    issueRequest: { id: 5, userId: 42, count: 1, requestId: "original" },
    matchEditorVersion: 10,
    blindEditorVersion: 11,
    operationEditorVersion: 12,
    metadataVersion: 13,
    lastRefresh: 14,
  };
  const nodes = new Map<
    string,
    {
      clears: number;
      value: string;
      classes: Set<string>;
      replaceChildren(): void;
      classList: {
        add(name: string): void;
        remove(name: string): void;
        toggle(name: string, hidden: boolean): void;
      };
    }
  >();
  const node = (id: string) => {
    let item = nodes.get(id);
    if (!item) {
      const classes = new Set<string>();
      item = {
        clears: 0,
        value: "original",
        classes,
        replaceChildren() {
          this.clears++;
        },
        classList: {
          add: (name) => {
            classes.add(name);
          },
          remove: (name) => {
            classes.delete(name);
          },
          toggle(name, hidden) {
            if (hidden) classes.add(name);
            else classes.delete(name);
          },
        },
      };
      nodes.set(id, item);
    }
    return item;
  };
  const actions: string[] = [],
    tasks: Promise<void>[] = [],
    notices: string[] = [],
    refresh = createAdminRefresh({
      view: () => state.tab,
      scope: () => 1,
      assertScope: () => {},
      stale: () => Object.assign(Error("stale"), { staleAdminRequest: true }),
    });
  const context: AdminNavigationContext = {
    state,
    adminRefresh: refresh,
    el: (id) => node(id) as unknown as AdminNavigationElements[typeof id],
    notice: (message) => {
      notices.push(message);
    },
    run(work) {
      const task = Promise.resolve(work()).then(() => {});
      tasks.push(task);
      return task;
    },
    load: async () => {
      actions.push("load");
    },
    loadOperations: async () => {
      actions.push("operations");
    },
    openOperation: async () => {
      actions.push("new");
    },
  };
  return { state, context, node, nodes, actions, tasks, notices, refresh };
}

test("serialized identity reset clears the original complete data scope and advances only the original version counters", () => {
  const x = fixture(),
    factory: typeof createAdminNavigation = vm.runInNewContext(
      "(" + createAdminNavigation.toString() + ")",
      { Date: { now: () => 1000 } },
    ),
    navigation = factory(x.context),
    ticket = x.refresh.foreground();
  const previous = x.state.metadata;
  navigation.resetAdminIdentity();
  assert.deepEqual(JSON.parse(JSON.stringify(x.state)), {
    tab: "matches",
    matches: [],
    blinds: [],
    matchId: 0,
    blindId: 0,
    serverOffset: 0,
    originalMatch: {},
    operations: [],
    operationId: 0,
    originalOperation: {},
    metadata: { tickets: [], blinds: [], awards: [] },
    issueRequest: null,
    matchEditorVersion: 11,
    blindEditorVersion: 12,
    operationEditorVersion: 13,
    metadataVersion: 14,
    lastRefresh: 1000,
  });
  assert.notEqual(x.state.metadata, previous);
  assert.throws(() => x.refresh.assertCurrent(ticket), { staleAdminRequest: true });
  for (const id of [
    "matchRows",
    "blindRows",
    "operationRows",
    "operationHead",
    "financeDetails",
    "matchFields",
    "operationFields",
    "scheduleMatchFields",
  ])
    assert.equal(x.node(id).clears, 1);
  for (const id of ["matchEditor", "blindEditor", "operationEditor"])
    assert.equal(x.node(id).classes.has("hide"), true);
  for (const id of ["matchData", "blindData", "operationData"]) assert.equal(x.node(id).value, "");
  assert.equal(x.actions.length, 0);
  assert.equal(x.notices.length, 1);
});

test("tab and operation navigation retain original visibility, ticket invalidation and version behavior", async () => {
  const x = fixture(),
    navigation = createAdminNavigation(x.context),
    old = x.refresh.foreground();
  navigation.switchTab("operations");
  await x.tasks[0];
  assert.equal(x.state.tab, "operations");
  assert.equal(x.node("operations").classes.has("hide"), false);
  assert.equal(x.node("matches").classes.has("hide"), true);
  assert.equal(x.node("blinds").classes.has("hide"), true);
  assert.throws(() => x.refresh.assertCurrent(old));
  assert.deepEqual(x.actions, ["load"]);
  const next = x.refresh.foreground();
  navigation.changeOperationKind();
  await x.tasks[1];
  assert.throws(() => x.refresh.assertCurrent(next));
  assert.equal(x.state.operationEditorVersion, 13);
  assert.equal(x.node("operationRows").clears, 1);
  assert.equal(x.node("operationEditor").classes.has("hide"), true);
  assert.deepEqual(x.actions, ["load", "operations"]);
  await navigation.newOperation();
  navigation.closeOperation();
  assert.deepEqual(x.actions, ["load", "operations", "new"]);
  assert.equal(x.state.operationEditorVersion, 14);
  assert.notEqual(
    x.state.issueRequest,
    null,
    "separate original clear-request event listeners retain that responsibility",
  );
  const verify = (state: AdminNavigationState): void => {
    // @ts-expect-error Invalidation counters remain numeric.
    state.metadataVersion = "1";
    // @ts-expect-error Clearing metadata keeps its original option collections.
    state.metadata = { tickets: 42, blinds: [], awards: [] };
  };
  void verify;
});

test("real navigation module replacement clears the original page owner and invalidates an old pending read without replaying mutations", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  let identity = { token: "old", agent: "7" },
    navigation!: ReturnType<typeof createAdminNavigation>;
  const calls: { url: string; resolve(response: AdminResponse): void; signal: AbortSignal }[] = [],
    options: AdminRequestsOptions = {
      identity: () => identity,
      onIdentityChange: () => navigation.resetAdminIdentity(),
      send: (url, request) =>
        new Promise((resolve) => {
          calls.push({ url, resolve, signal: request.signal });
        }),
    };
  const client = createAdminRequests(options);
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0);
    navigation = old.createAdminNavigation(x.context);
    const read = client.request("/matches").catch((error: unknown) => error),
      mutation = client
        .request("/tickets/5/issue", "POST", { requestId: "original" })
        .catch((error: unknown) => error);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminNavigation, next.createAdminNavigation);
    navigation = next.createAdminNavigation(x.context);
    identity = { token: "new", agent: "8" };
    client.sync();
    assert.equal(x.state.matchId, 0);
    assert.equal(x.state.issueRequest, null);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(calls[1].signal.aborted, false);
    calls[0].resolve({ ok: true, json: async () => ({ code: 0, data: [{ id: 1 }] }) });
    calls[1].resolve({ ok: true, json: async () => ({ code: 0, data: { issued: 1 } }) });
    assert.equal(((await read) as { staleAdminRequest?: unknown }).staleAdminRequest, true);
    assert.equal(((await mutation) as { staleAdminRequest?: unknown }).staleAdminRequest, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(x.state.matches, []);
    assert.equal(client.stats().pendingReads, 0);
  } finally {
    client.dispose();
    hot.close();
  }
});

test("identity reset prevents a previously opened match editor from restoring cleared data when metadata finishes", async () => {
  const x = fixture(),
    navigation = createAdminNavigation(x.context),
    pending: { resolve(value: unknown): void }[] = [];
  const editor = createAdminMatchEditor({
    state: x.state,
    adminRequests: {
      sync: () => 1,
      assertScope: () => {},
      stale: () => Object.assign(Error("stale"), { staleAdminRequest: true }),
    },
    api: () =>
      new Promise((resolve) => {
        pending.push({ resolve });
      }),
    el: (id) => x.node(id) as never,
    setEditorLoading() {},
    buildMatchFields() {
      assert.fail("old editor cannot render after reset");
    },
    mergeFields: (_root, data) => data,
    cleanMatch: (data) => data,
  });
  const opening = editor.openMatch({ id: 9 }),
    rejected = assert.rejects(opening, { staleAdminRequest: true });
  navigation.resetAdminIdentity();
  for (const request of pending) request.resolve([{ id: 9 }]);
  await rejected;
  assert.equal(x.state.matchId, 0);
  assert.deepEqual(x.state.originalMatch, {});
  assert.deepEqual(x.state.metadata, { tickets: [], blinds: [], awards: [] });
  assert.equal(x.node("matchData").value, "");
});
