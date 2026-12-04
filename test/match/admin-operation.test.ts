import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import {
  createAdminFields,
  createAdminOperationEditor,
} from "../fixtures/legacy-match-ui/admin-forms.ts";
import type {
  AdminFieldContext,
  AdminFieldData,
} from "../fixtures/legacy-match-ui/admin-field-types.ts";
import type {
  AdminOperationContext,
  AdminOperationEditorState,
  AdminOperationElements,
  AdminIssueRequest,
} from "../fixtures/legacy-match-ui/admin-operation-types.ts";

class Element {
  children: Element[] = [];
  dataset: Record<string, string> = {};
  type = "";
  checked = false;
  disabled = false;
  min = "";
  step = "";
  textContent = "";
  private stored = "";
  classList = { remove: (_name: string) => {} };
  set value(value: unknown) {
    this.stored = String(value);
  }
  get value(): string {
    return this.stored;
  }
  append(...children: Element[]) {
    this.children.push(...children);
  }
  replaceChildren() {
    this.children = [];
  }
  querySelectorAll(): Element[] {
    return this.children.flatMap((child) => [
      ...(child.dataset.field ? [child] : []),
      ...child.querySelectorAll(),
    ]);
  }
}
function fixture() {
  let backing: AdminOperationEditorState = {
      operationEditorVersion: 0,
      operationId: 0,
      originalOperation: {},
      issueRequest: null,
    },
    identity = 1,
    randomCalls = 0;
  const state = Object.defineProperties(
    {},
    Object.fromEntries(
      Object.keys(backing).map((key) => [
        key,
        {
          get: () => backing[key as keyof AdminOperationEditorState],
          set: (value: unknown) => {
            (backing as unknown as Record<string, unknown>)[key] = value;
          },
        },
      ]),
    ),
  ) as AdminOperationEditorState;
  const elements = {
    operationEditor: new Element(),
    operationData: new Element(),
    operationKind: new Element(),
    operationFields: new Element(),
    scheduleMatchFields: new Element(),
    operationTitle: new Element(),
  };
  elements.operationKind.value = "schedules";
  const doc = {
    createElement: (_tag: string) => new Element(),
    createTextNode: (text: string) => {
      const node = new Element();
      node.textContent = text;
      return node;
    },
  };
  const fields = createAdminFields({
    document: doc as unknown as AdminFieldContext["document"],
    getMetadata: () => ({ tickets: [], blinds: [], awards: [] }),
  });
  const loading: boolean[] = [],
    metadata: { resolve(): void; reject(error: unknown): void }[] = [],
    built: AdminFieldData[] = [];
  const stale = () => Object.assign(Error("stale operation"), { staleAdminRequest: true });
  const context: AdminOperationContext = {
    state,
    document: doc as unknown as AdminOperationContext["document"],
    inputField: fields.inputField,
    buildMatchFields(element, row, forSchedule) {
      built.push(row);
      fields.buildMatchFields(element, row, forSchedule);
    },
    el: (id) => (elements as unknown as AdminOperationElements)[id],
    adminRequests: {
      sync: () => identity,
      assertScope(expected) {
        if (expected !== identity) throw stale();
      },
      stale,
    },
    setEditorLoading(_element, value) {
      loading.push(value);
    },
    fetchMetadata: () =>
      new Promise((resolve, reject) => {
        metadata.push({ resolve, reject });
      }),
    getRandomValues(array) {
      randomCalls++;
      for (let index = 0; index < array.length; index++) array[index] = index + randomCalls;
      return array;
    },
  };
  return {
    state,
    context,
    elements,
    loading,
    metadata,
    built,
    get randomCalls() {
      return randomCalls;
    },
    reset() {
      identity++;
      backing = {
        operationEditorVersion: backing.operationEditorVersion + 1,
        operationId: 0,
        originalOperation: {},
        issueRequest: null,
      };
    },
  };
}
const controls = (element: Element) =>
  new Map(element.querySelectorAll().map((input) => [input.dataset.field, input]));

test("typed operation forms preserve schedule payloads, ticket inventory controls, rate precision and award data", async () => {
  const x = fixture(),
    editor = createAdminOperationEditor(x.context),
    template = { init_point: 100, min_player: 2, custom: { retained: true } },
    row = { id: 8, schedule_kind: "once", timezone: "UTC", payload: JSON.stringify(template) };
  const opening = editor.openOperation(row);
  assert.equal(x.elements.operationData.value, "");
  assert.equal(x.loading.at(-1), true);
  assert.equal(controls(x.elements.operationFields).get("schedule_kind")?.value, "once");
  x.metadata[0].resolve();
  await opening;
  const schedule = JSON.parse(x.elements.operationData.value);
  assert.deepEqual(schedule.match, template);
  assert.equal(schedule.payload, undefined);
  assert.equal(x.state.originalOperation.payload, row.payload);
  assert.equal(controls(x.elements.scheduleMatchFields).has("start_time"), false);
  assert.equal(x.loading.at(-1), false);
  x.elements.operationKind.value = "tickets";
  await editor.openOperation({ id: 4, name: "ticket", num: 10, remain: 8 });
  assert.equal(controls(x.elements.operationFields).get("remain")?.disabled, true);
  assert.equal(controls(x.elements.operationFields).get("num")?.disabled, false);
  assert.equal(JSON.parse(x.elements.operationData.value).remain, 8);
  x.elements.operationKind.value = "ticket-rates";
  await editor.openOperation({ currency: "EUR", rate: "123.45678901" });
  assert.equal(controls(x.elements.operationFields).get("rate")?.value, "123.45678901");
  assert.equal(JSON.parse(x.elements.operationData.value).rate, "123.45678901");
  const detail = [{ rank: 1, items: [{ kind: "money", currency: "CNY", amount: 100 }] }];
  x.elements.operationKind.value = "awards";
  await editor.openOperation({ name: "prize", detail });
  assert.deepEqual(JSON.parse(x.elements.operationData.value).detail, detail);
  assert.equal(x.randomCalls, 0);
});

test("replacing an unfinished schedule with another editor or closing it prevents stale completion from unlocking or overwriting controls", async () => {
  const x = fixture(),
    editor = createAdminOperationEditor(x.context),
    old = editor.openOperation({ id: 8 }),
    rejected = assert.rejects(old, { staleAdminRequest: true });
  x.elements.operationKind.value = "tickets";
  await editor.openOperation({ id: 9, name: "current ticket", remain: 7 });
  const data = x.elements.operationData.value,
    controlsBefore = controls(x.elements.operationFields);
  x.metadata[0].resolve();
  await rejected;
  assert.equal(x.elements.operationData.value, data);
  assert.equal(x.state.operationId, 9);
  assert.equal(controls(x.elements.operationFields).get("remain"), controlsBefore.get("remain"));
  assert.deepEqual(x.loading, [true, true, false]);
  assert.equal(x.built.length, 0);
  x.elements.operationKind.value = "schedules";
  const closing = editor.openOperation({ id: 10 }),
    closed = assert.rejects(closing, { staleAdminRequest: true });
  x.state.operationEditorVersion++;
  x.metadata[1].resolve();
  await closed;
  assert.equal(x.loading.at(-1), true);
  assert.equal(x.elements.operationData.value, "");
});

test("real operation module replacement keeps original page accessors and rejects an old identity before installing schedule metadata", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminOperationEditor(x.context),
      pending = first.openOperation({ id: 8 }),
      rejected = assert.rejects(pending, { staleAdminRequest: true });
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminOperationEditor, next.createAdminOperationEditor);
    x.reset();
    const current = next.createAdminOperationEditor(x.context),
      fresh = current.openOperation({ id: 9 });
    x.metadata[0].resolve();
    await rejected;
    assert.equal(x.built.length, 0);
    assert.equal(x.state.operationId, 9);
    x.metadata[1].resolve();
    await fresh;
    assert.equal(x.built.length, 1);
    assert.equal(JSON.parse(x.elements.operationData.value).id, 9);
    assert.equal(x.state.originalOperation.id, 9);
    assert.equal(x.randomCalls, 0);
  } finally {
    hot.close();
  }
});

test("serialized issuance editor creates one original request key per explicit opening and leaves it intact while controls change", () => {
  const x = fixture(),
    context = vm.createContext({ structuredClone }),
    factory: typeof createAdminOperationEditor = vm.runInContext(
      "(" + createAdminOperationEditor.toString() + ")",
      context,
    ),
    editor = factory(x.context);
  editor.openIssue({ id: 5, name: "original ticket" });
  const request = x.state.issueRequest!;
  assert.equal(x.randomCalls, 1);
  assert.equal(x.state.operationEditorVersion, 1);
  assert.equal(request.id, 5);
  assert.match(request.requestId, /^ticket:[a-f0-9]{32}$/);
  assert.equal(x.elements.operationTitle.textContent, "发放门票：original ticket");
  const inputs = controls(x.elements.operationFields);
  inputs.get("userId")!.value = 42;
  inputs.get("count")!.value = 2;
  assert.equal(x.state.issueRequest, request);
  assert.equal(request.userId, 0);
  assert.equal(request.count, 1);
  assert.equal(x.randomCalls, 1);
  assert.deepEqual(JSON.parse(x.elements.operationData.value), {
    id: 5,
    count: 1,
    userId: 0,
    requestId: request.requestId,
  });
  editor.openIssue({ id: 5, name: "original ticket" });
  assert.equal(x.randomCalls, 2);
  assert.notEqual(x.state.issueRequest?.requestId, request.requestId);
  const verify = (issue: AdminIssueRequest): void => {
    // @ts-expect-error Locally prepared issuance counts are numeric.
    issue.count = "2";
    // @ts-expect-error Issuance keys retain their generated string format.
    issue.requestId = 42;
  };
  void verify;
});
