import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import {
  createAdminMatchEditor,
  createAdminFields,
} from "../fixtures/legacy-match-ui/admin-forms.ts";
import type {
  AdminMatchEditorContext,
  AdminMatchEditorState,
  AdminMatchEditorElements,
} from "../fixtures/legacy-match-ui/admin-editor-types.ts";
import type {
  AdminFieldContext,
  AdminFieldData,
} from "../fixtures/legacy-match-ui/admin-field-types.ts";

function fixture() {
  let backing: AdminMatchEditorState = {
      metadata: { tickets: [], blinds: [], awards: [] },
      metadataVersion: 0,
      matchEditorVersion: 0,
      matchId: 0,
      originalMatch: {},
    },
    scope = 1;
  const state = Object.defineProperties(
    {},
    Object.fromEntries(
      Object.keys(backing).map((key) => [
        key,
        {
          get: () => backing[key as keyof AdminMatchEditorState],
          set: (value: unknown) => {
            (backing as unknown as Record<string, unknown>)[key] = value;
          },
        },
      ]),
    ),
  ) as AdminMatchEditorState;
  const fields: {
      type: string;
      value: string;
      checked: boolean;
      disabled: boolean;
      dataset: Record<string, string>;
    }[] = [],
    built: AdminFieldData[] = [],
    loading: boolean[] = [];
  const elements = {
    matchEditor: { classList: { remove: (_name: string) => {} } },
    matchFields: {
      replaceChildren() {
        fields.length = 0;
      },
      querySelectorAll: () => fields,
    },
    matchTitle: { textContent: "" },
    matchData: { value: "" },
  };
  const calls: { path: string; resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  const fieldHelper = createAdminFields({
    document: {} as AdminFieldContext["document"],
    getMetadata: () => state.metadata,
  });
  const stale = () => Object.assign(Error("stale editor"), { staleAdminRequest: true });
  const context: AdminMatchEditorContext = {
    state,
    adminRequests: {
      sync: () => scope,
      assertScope(expected) {
        if (expected !== scope) throw stale();
      },
      stale,
    },
    api: (path) =>
      new Promise((resolve, reject) => {
        calls.push({ path, resolve, reject });
      }),
    el: (id) => (elements as unknown as AdminMatchEditorElements)[id],
    setEditorLoading(_element, value) {
      loading.push(value);
    },
    buildMatchFields(_element, row) {
      built.push(row);
    },
    mergeFields: fieldHelper.mergeFields,
    cleanMatch: fieldHelper.cleanMatch,
  };
  const finish = (offset: number, id: number, fail?: string) => {
    for (let i = offset; i < offset + 3; i++) {
      if (calls[i].path === fail) calls[i].reject(Error("optional metadata unavailable"));
      else calls[i].resolve([{ id, name: "option " + id }]);
    }
  };
  return {
    context,
    state,
    elements,
    fields,
    built,
    loading,
    calls,
    finish,
    changeIdentity() {
      scope++;
      backing = {
        metadata: { tickets: [], blinds: [], awards: [] },
        metadataVersion: backing.metadataVersion + 1,
        matchEditorVersion: backing.matchEditorVersion + 1,
        matchId: 0,
        originalMatch: {},
      };
    },
  };
}

test("newer metadata reads supersede older ones and one failed optional collection leaves the original empty fallback", async () => {
  const x = fixture(),
    editor = createAdminMatchEditor(x.context),
    old = editor.fetchMetadata(),
    rejected = assert.rejects(old, { staleAdminRequest: true }),
    next = editor.fetchMetadata();
  assert.deepEqual(
    x.calls.map((call) => call.path),
    ["/tickets", "/blinds", "/awards", "/tickets", "/blinds", "/awards"],
  );
  x.finish(3, 2, "/blinds");
  await next;
  x.finish(0, 1);
  await rejected;
  assert.deepEqual(x.state.metadata, {
    tickets: [{ id: 2, name: "option 2" }],
    blinds: [],
    awards: [{ id: 2, name: "option 2" }],
  });
  assert.equal(x.state.metadataVersion, 2);
});

test("switching editor target or closing the form rejects its old response before rendering or clearing the current loading guard", async () => {
  const x = fixture(),
    editor = createAdminMatchEditor(x.context),
    first = { id: 1, name: "first" },
    second = { id: 2, name: "second" };
  const old = editor.openMatch(first),
    rejected = assert.rejects(old, { staleAdminRequest: true }),
    next = editor.openMatch(second);
  assert.equal(x.state.matchId, 2);
  assert.notEqual(x.state.originalMatch, second);
  assert.equal(x.elements.matchTitle.textContent, "正在加载比赛配置…");
  x.finish(0, 1);
  await rejected;
  assert.equal(x.built.length, 0);
  assert.deepEqual(x.loading, [true, true]);
  x.finish(3, 2);
  await next;
  assert.equal(x.built[0], second);
  assert.equal(x.elements.matchTitle.textContent, "编辑比赛 2");
  assert.deepEqual(x.loading, [true, true, false]);
  const closing = editor.openMatch({ id: 3 }),
    closed = assert.rejects(closing, { staleAdminRequest: true });
  x.state.matchEditorVersion++;
  x.finish(6, 3);
  await closed;
  assert.equal(x.built.length, 1);
  assert.equal(x.loading.at(-1), true);
});

test("a pending editor crossing real module replacement and identity reset reads original page accessors without reviving stale metadata", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminMatchEditor(x.context);
    const pending = first.openMatch({ id: 9, name: "old identity" }),
      rejected = assert.rejects(pending, { staleAdminRequest: true });
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminMatchEditor, next.createAdminMatchEditor);
    x.changeIdentity();
    const current = next.createAdminMatchEditor(x.context),
      fresh = current.openMatch({ id: 10, name: "new identity" });
    x.finish(0, 9);
    await rejected;
    assert.deepEqual(x.state.metadata, { tickets: [], blinds: [], awards: [] });
    assert.equal(x.built.length, 0);
    assert.equal(x.state.matchId, 10);
    x.finish(3, 10);
    await fresh;
    assert.equal(x.state.metadata.tickets[0].id, 10);
    assert.equal(x.built[0].name, "new identity");
    assert.equal(x.state.originalMatch.name, "new identity");
  } finally {
    hot.close();
  }
});

test("serialized editor returns only original JSON differences, clears runtime fields and preserves the saved baseline and current controls", async () => {
  const x = fixture(),
    context = vm.createContext({ structuredClone }),
    factory: typeof createAdminMatchEditor = vm.runInContext(
      "(" + createAdminMatchEditor.toString() + ")",
      context,
    ),
    editor = factory(x.context);
  const row = {
    id: 9,
    agent_id: 7,
    register_gold: 100,
    award_id: 5,
    award_json: "original",
    custom: { b: 2, a: 1 },
    championship_name: "same",
  };
  const opening = editor.openMatch(row);
  x.finish(0, 1);
  await opening;
  x.fields.push(
    {
      type: "number",
      value: "999",
      checked: false,
      disabled: true,
      dataset: { field: "register_gold", initial: "100" },
    },
    {
      type: "select-one",
      value: "6",
      checked: false,
      disabled: false,
      dataset: { field: "award_id", initial: "5", numeric: "true" },
    },
  );
  x.elements.matchData.value = JSON.stringify({
    ...row,
    custom: { a: 1, b: 2 },
    championship_name: "changed",
  });
  const changes = editor.readMatchFields();
  assert.deepEqual(JSON.parse(JSON.stringify(changes)), {
    award_id: 6,
    award_json: "",
    custom: { a: 1, b: 2 },
    championship_name: "changed",
  });
  assert.equal(x.state.originalMatch.award_id, 5);
  assert.equal(x.state.originalMatch.award_json, "original");
  assert.equal(row.championship_name, "same");
  assert.equal(x.fields[1].value, "6");
  x.state.matchId = 0;
  const created = editor.readMatchFields();
  assert.equal(created.register_gold, 100);
  assert.equal(created.id, undefined);
  assert.equal(created.agent_id, undefined);
  const verify = (state: AdminMatchEditorState): void => {
    // @ts-expect-error Editor versions are numeric page counters.
    state.matchEditorVersion = "2";
    // @ts-expect-error Metadata values use option collections, not a scalar response.
    state.metadata.tickets = 42;
  };
  void verify;
});
