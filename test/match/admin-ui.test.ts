import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createAdminUi, installAdminPolling } from "../fixtures/legacy-match-ui/admin-forms.ts";
import { createAdminSubmissions } from "../fixtures/legacy-match-ui/admin-submissions.ts";
import { createAdminRefresh } from "../fixtures/legacy-match-ui/admin-refresh.ts";
import type {
  AdminUiContext,
  AdminPollingContext,
  AdminPollingState,
  AdminPollingRow,
} from "../fixtures/legacy-match-ui/admin-ui-types.ts";

function fixture() {
  let scope = 1;
  const locks = createAdminSubmissions(),
    notice = { textContent: "" as unknown, dataset: {} as Record<string, string> };
  const created: { textContent: string; type: string; disabled: boolean; onclick?: () => void }[] =
    [];
  const document = {
    createElement: (_name: string) => {
      const node = { textContent: "", type: "", disabled: false };
      created.push(node);
      return node;
    },
  };
  const context: AdminUiContext = {
    document: document as unknown as AdminUiContext["document"],
    el: () => notice as unknown as HTMLElement,
    adminRequests: { sync: () => scope },
    adminSubmissions: locks,
    api: async () => ({ original: true }),
    adminRefresh: { assertCurrent() {} },
  };
  const button = { disabled: false },
    attributes = new Map<string, string>(),
    form = {
      dataset: {} as Record<string, string>,
      querySelectorAll: () => [button],
      getAttribute: (key: string) => attributes.get(key),
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      removeAttribute: (key: string) => attributes.delete(key),
    };
  return {
    context,
    locks,
    notice,
    created,
    form,
    button,
    change() {
      scope++;
    },
  };
}

test("typed UI preserves loading and submission ownership, messages and scoped error handling", async () => {
  const x = fixture(),
    ui = createAdminUi(x.context),
    form = x.form as unknown as HTMLElement;
  let calls = 0,
    release!: () => void;
  ui.setEditorLoading(form, true);
  assert.equal(x.button.disabled, true);
  assert.equal(
    ui.submitForm(form, () => {
      calls++;
    }),
    false,
  );
  assert.equal(calls, 0);
  assert.equal(x.notice.dataset.error, "true");
  ui.setEditorLoading(form, false);
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    pending = ui.submitForm(form, () => {
      calls++;
      return gate;
    });
  assert.notEqual(pending, false);
  assert.equal(x.button.disabled, true);
  assert.equal(
    ui.submitForm(form, () => assert.fail("duplicate work")),
    false,
  );
  ui.setEditorLoading(form, true);
  release();
  await pending;
  assert.equal(x.locks.stats().pendingForms, 0);
  assert.equal(x.form.getAttribute("aria-busy"), undefined);
  assert.equal(x.button.disabled, true);
  ui.setEditorLoading(form, false);
  assert.equal(x.button.disabled, false);
  await ui.run(() => {
    throw Error("original error");
  });
  assert.equal(x.notice.textContent, "original error");
  assert.equal(x.notice.dataset.error, "true");
  ui.notice("unchanged");
  await ui.run(() => {
    throw { staleAdminRequest: true, message: "old" };
  });
  assert.equal(x.notice.textContent, "unchanged");
});

test("serialized UI buttons retain their captured scope and restore busy state after an accepted task completes", async () => {
  const x = fixture(),
    factory: typeof createAdminUi = vm.runInNewContext("(" + createAdminUi.toString() + ")"),
    ui = factory(x.context);
  let calls = 0,
    release!: () => void;
  const button = ui.button("save", () => {
    calls++;
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  }) as unknown as (typeof x.created)[number];
  assert.equal(button.type, "button");
  assert.equal(button.textContent, "save");
  button.onclick!();
  assert.equal(button.disabled, true);
  assert.equal(calls, 1);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(button.disabled, false);
  x.change();
  button.onclick!();
  assert.equal(calls, 1);
  assert.equal(button.disabled, false);
  assert.equal(x.notice.dataset.error, "true");
  const cell = ui.cell(
    {
      append(node: unknown) {
        assert.equal(node, x.created.at(-1));
      },
    } as unknown as HTMLElement,
    "<script>raw text</script>",
  );
  assert.equal(cell.textContent, "<script>raw text</script>");
  const verify = (context: AdminUiContext): void => {
    // @ts-expect-error Requests keep the numeric identity version.
    context.adminRequests.sync = () => "version";
    // @ts-expect-error UI controls require an actual DOM container capability.
    ui.setEditorLoading({}, true);
  };
  void verify;
});

test("real UI module replacement shares original form locks and ignores errors from a prior page identity", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  let reject!: (error: unknown) => void;
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminUi(x.context),
      form = x.form as unknown as HTMLElement;
    const pending = first.submitForm(
      form,
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    assert.notEqual(pending, false);
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminUi, next.createAdminUi);
    const current = next.createAdminUi(x.context);
    assert.equal(
      current.submitForm(form, () => assert.fail("same original lock")),
      false,
    );
    x.change();
    current.notice("new identity");
    reject(Error("late old failure"));
    await pending;
    assert.equal(x.notice.textContent, "new identity");
    assert.equal(x.locks.stats().pendingForms, 0);
    assert.equal(x.button.disabled, false);
  } finally {
    hot.close();
  }
});

test("editor and view request wrappers retain finally checks on both success and failure", async () => {
  const x = fixture(),
    original = Error("original request failure"),
    stale = Error("scope changed");
  let checks = 0;
  x.context.api = async () => {
    throw original;
  };
  const ui = createAdminUi(x.context);
  await assert.rejects(
    ui.editorRequest(() => {
      checks++;
    }, "/matches"),
    (error) => error === original,
  );
  assert.equal(checks, 1);
  await assert.rejects(
    ui.editorRequest(() => {
      throw stale;
    }, "/matches"),
    (error) => error === stale,
  );
  const ticket = { epoch: 0, sequence: 1, view: "matches", scope: 1, kind: "foreground" as const };
  x.context.adminRefresh.assertCurrent = () => {
    throw stale;
  };
  await assert.rejects(ui.viewRequest(ticket, "/matches"), (error) => error === stale);
});

test("serialized polling respects visibility, active tab, credentials, elapsed time and current refresh tickets and clears its timer on pagehide", async () => {
  let at = 10000,
    rendered = 0,
    checked = 0,
    work: () => void = () => {},
    onHide: () => void = () => {},
    active = false;
  const state: AdminPollingState = { tab: "matches", lastRefresh: 0, matches: [], serverOffset: 0 },
    document = { hidden: true },
    input = { value: "key" },
    refresh = createAdminRefresh({
      view: () => state.tab,
      scope: () => 1,
      assertScope: () => {},
      stale: () => Error("stale"),
    });
  const calls: string[] = [],
    tasks: Promise<void>[] = [],
    results: { resolve(rows: AdminPollingRow[]): void }[] = [];
  const timer = { original: true };
  const context: AdminPollingContext = {
    state,
    document,
    el: () => input as HTMLInputElement,
    adminRequests: {
      sync() {
        checked++;
        return 1;
      },
    },
    adminRefresh: refresh,
    renderMatches() {
      rendered++;
    },
    run(task) {
      const promise = Promise.resolve(task()).then(() => {});
      tasks.push(promise);
      return promise;
    },
    viewRequest: async (ticket, path) => {
      calls.push(path);
      const rows = await new Promise<AdminPollingRow[]>((resolve) => {
        results.push({ resolve });
      });
      refresh.assertCurrent(ticket);
      return rows;
    },
    setInterval(callback, delay) {
      assert.equal(delay, 1000);
      work = callback;
      active = true;
      return timer;
    },
    clearInterval(value) {
      assert.equal(value, timer);
      active = false;
    },
    addEventListener(event, callback, options) {
      assert.equal(event, "pagehide");
      assert.equal(options.once, true);
      onHide = callback;
    },
  };
  const factory: typeof installAdminPolling = vm.runInNewContext(
    "(" + installAdminPolling.toString() + ")",
    { Date: { now: () => at } },
  );
  assert.equal(factory(context), timer);
  const tick = () => {
    if (active) work();
  };
  tick();
  assert.equal(rendered, 0);
  document.hidden = false;
  state.tab = "operations";
  tick();
  assert.equal(checked, 0);
  state.tab = "matches";
  input.value = "";
  tick();
  assert.equal(rendered, 1);
  assert.equal(calls.length, 0);
  input.value = "key";
  const foreground = refresh.foreground();
  tick();
  assert.equal(calls.length, 0);
  refresh.finish(foreground);
  tick();
  assert.deepEqual(calls, ["/matches"]);
  assert.equal(state.lastRefresh, 10000);
  at = 16000;
  tick();
  assert.equal(calls.length, 1, "pending background ticket prevents another read");
  results[0].resolve([{ admin: { serverNow: 17000 } }]);
  await tasks[0];
  assert.equal(state.serverOffset, 1000);
  assert.equal(state.matches.length, 1);
  assert.equal(refresh.stats().backgroundReads, 0);
  at = 14999;
  tick();
  assert.equal(calls.length, 1);
  at = 15000;
  tick();
  assert.equal(calls.length, 2);
  results[1].resolve([]);
  await tasks[1];
  assert.equal(state.matches.length, 0);
  assert.equal(state.serverOffset, 1000);
  onHide();
  at = 30000;
  tick();
  assert.equal(calls.length, 2);
  assert.equal(active, false);
});
