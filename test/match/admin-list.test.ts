import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createAdminLists } from "../fixtures/legacy-match-ui/admin-forms.ts";
import { createAdminRefresh } from "../fixtures/legacy-match-ui/admin-refresh.ts";
import type {
  AdminListContext,
  AdminListState,
  AdminListElements,
  AdminListRow,
  AdminMatchListRow,
} from "../fixtures/legacy-match-ui/admin-list-types.ts";
import type { AdminUiWork } from "../fixtures/legacy-match-ui/admin-ui-types.ts";

class Element {
  children: Element[] = [];
  textContent = "";
  value = "";
  checked = false;
  hidden = false;
  work?: AdminUiWork;
  classList = {
    remove: (_name: string) => {
      this.hidden = false;
    },
  };
  append(...elements: Element[]) {
    this.children.push(...elements);
  }
  replaceChildren() {
    this.children = [];
  }
}
function fixture() {
  const state: AdminListState = {
    tab: "matches",
    matches: [],
    blinds: [],
    operations: [],
    serverOffset: 0,
    blindEditorVersion: 0,
    blindId: 0,
    operationListVersion: 0,
  };
  let identity = 1,
    confirmed = true,
    reason: string | null = "original reason",
    deferred = false;
  const elements = new Map<string, Element>(),
    node = (id: string) => {
      let element = elements.get(id);
      if (!element) {
        element = new Element();
        elements.set(id, element);
      }
      return element;
    };
  node("operationKind").value = "tickets";
  const requests: { path: string; resolve(value: unknown): void; reject(error: unknown): void }[] =
      [],
    mutations: { path: string; method?: string; body?: unknown }[] = [],
    opened: { kind: string; row: AdminListRow }[] = [],
    messages: unknown[] = [];
  const stale = () => Object.assign(Error("stale list"), { staleAdminRequest: true }),
    refresh = createAdminRefresh({
      view: () => state.tab,
      scope: () => identity,
      assertScope(expected) {
        if (expected !== identity) throw stale();
      },
      stale,
    });
  const replies = new Map<string, AdminListRow[]>();
  const context: AdminListContext = {
    state,
    states: ["draft", "registered", "running", "finished", "cancelled"],
    document: { createElement: () => new Element() } as unknown as AdminListContext["document"],
    el: (id) => node(id) as unknown as AdminListElements[typeof id],
    adminRequests: {
      sync: () => identity,
      assertScope(expected) {
        if (expected !== identity) throw stale();
      },
      stale,
    },
    adminRefresh: refresh,
    async viewRequest<T>(ticket, path): Promise<T> {
      const result = deferred
        ? await new Promise((resolve, reject) => {
            requests.push({ path, resolve, reject });
          })
        : replies.get(path) || [];
      refresh.assertCurrent(ticket);
      return result as T;
    },
    api: async (path, method, body) => {
      mutations.push({ path, method, body });
      return { original: true };
    },
    button(label, work) {
      const button = new Element();
      button.textContent = label;
      button.work = work;
      return button as unknown as HTMLButtonElement;
    },
    cell(row, text) {
      const cell = new Element();
      cell.textContent = text == null ? "" : String(text);
      (row as unknown as Element).append(cell);
      return cell as unknown as HTMLTableCellElement;
    },
    notice: (message) => {
      messages.push(message);
    },
    confirm: () => confirmed,
    prompt: () => reason,
    openMatch: async (row) => {
      opened.push({ kind: "match", row });
    },
    openOperation: async (row) => {
      opened.push({ kind: "operation", row });
    },
    openIssue: (row) => {
      opened.push({ kind: "issue", row });
    },
  };
  return {
    state,
    context,
    node,
    requests,
    mutations,
    opened,
    messages,
    refresh,
    replies,
    defer() {
      deferred = true;
    },
    changeIdentity() {
      identity++;
      refresh.invalidate();
    },
    confirm(value: boolean) {
      confirmed = value;
    },
    prompt(value: string | null) {
      reason = value;
    },
  };
}
const buttons = (row: Element) =>
  row.children.flatMap((cell) => cell.children).filter((node) => node.work);
const button = (row: Element, label: string) => {
  const found = buttons(row).find((button) => button.textContent === label);
  assert.ok(found, label);
  return found;
};

test("serialized match status and rendering preserve pause, late-registration, archive and pending filters with the original row actions", () => {
  const x = fixture(),
    factory: typeof createAdminLists = vm.runInNewContext("(" + createAdminLists.toString() + ")", {
      Date: { now: () => 10000 },
    }),
    lists = factory(x.context);
  const running: AdminMatchListRow = {
    id: 1,
    state: 2,
    championship_name: "current",
    admin: { lateOpen: true, lateLevel: 2, lateDeadline: 70000 },
    tournament_clock: { nextBlindAt: 80000 },
  };
  assert.equal(lists.matchView(running).state, "延迟报名中");
  assert.equal(lists.matchView(running).window, "截止第 2 级；剩余 1分0秒");
  const paused = {
    ...running,
    tournament_clock: { pauseRequested: true, pauseAt: 10000, autoPauseIndex: 1 },
  };
  assert.equal(lists.matchView(paused).state, "自动暂停点（待管理员恢复）");
  x.state.matches = [
    running,
    { id: 2, state: 0, championship_name: "draft" },
    { id: 3, state: 4, championship_name: "archive", admin: { archived: true } },
    { id: 4, state: 3, championship_name: "pending", admin: { prizesPending: 1 } },
  ];
  lists.renderMatches();
  assert.equal(x.node("matchRows").children.length, 3);
  assert.ok(button(x.node("matchRows").children[0], "终止并全退"));
  assert.ok(button(x.node("matchRows").children[1], "开放报名"));
  assert.ok(button(x.node("matchRows").children[2], "归档"));
  x.node("pendingOnly").checked = true;
  lists.renderMatches();
  assert.equal(x.node("matchRows").children.length, 1);
  assert.equal(x.node("matchRows").children[0].children[0].textContent, "4");
  x.node("pendingOnly").checked = false;
  x.node("stateFilter").value = "late";
  lists.renderMatches();
  assert.equal(x.node("matchRows").children.length, 1);
  x.node("stateFilter").value = "paused";
  x.state.matches = [paused];
  lists.renderMatches();
  assert.equal(x.node("matchRows").children.length, 1);
  assert.ok(button(x.node("matchRows").children[0], "恢复比赛"));
});

test("match control actions retain original confirmation, reason and paths and use text-only financial diagnostics", async () => {
  const x = fixture(),
    lists = createAdminLists(x.context),
    row: AdminMatchListRow = {
      id: 9,
      state: 2,
      championship_name: "<script>name</script>",
      admin: { refundsPending: 1, errors: [{ userId: 42, message: "<script>error</script>" }] },
    };
  x.state.matches = [row];
  lists.renderMatches();
  const rendered = x.node("matchRows").children[0];
  assert.equal(rendered.children[1].textContent, "<script>name</script>");
  await button(rendered, "查看 / 编辑").work!();
  assert.equal(x.opened[0].row, row);
  x.prompt(null);
  await button(rendered, "终止并全退").work!();
  assert.equal(x.mutations.length, 0);
  x.prompt("original reason");
  await button(rendered, "终止并全退").work!();
  assert.deepEqual(x.mutations[0], {
    path: "/matches/9/terminate",
    method: "POST",
    body: { reason: "original reason" },
  });
  lists.showFinance(row);
  assert.ok(
    x
      .node("financeDetails")
      .children.some((node) => node.textContent === "玩家 42：<script>error</script>"),
  );
  x.state.matches = [{ id: 10, state: 0 }];
  lists.renderMatches();
  x.confirm(false);
  await button(x.node("matchRows").children[0], "删除草稿").work!();
  assert.equal(x.mutations.length, 1);
});

test("blind rendering preserves malformed-plan fallback, selected editor data and the original deletion confirmation", async () => {
  const x = fixture(),
    lists = createAdminLists(x.context),
    row = { id: 8, name: "original blind", data: "malformed json" };
  x.state.blinds = [row, { id: 9, name: "wrong shape", data: { not: "an array" } }];
  lists.renderBlinds();
  const first = x.node("blindRows").children[0],
    second = x.node("blindRows").children[1];
  assert.equal(first.children[2].textContent, "0");
  assert.equal(second.children[2].textContent, "配置有误");
  await button(first, "编辑").work!();
  assert.equal(x.state.blindEditorVersion, 1);
  assert.equal(x.state.blindId, 8);
  assert.equal(x.node("blindName").value, "original blind");
  assert.equal(x.node("blindData").value, "[]");
  assert.equal(row.data, "malformed json");
  x.confirm(false);
  await button(first, "删除").work!();
  assert.equal(x.mutations.length, 0);
  x.confirm(true);
  await button(first, "删除").work!();
  assert.deepEqual(x.mutations[0], { path: "/blinds/8", method: "DELETE", body: undefined });
});

test("real list factory replacement rejects an older read without releasing the current ticket or replacing the new collection", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-forms.ts", import.meta.url)),
    ]),
    x = fixture();
  x.defer();
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-forms.ts") = await hot.load(0, 0),
      first = old.createAdminLists(x.context),
      pending = first.load(),
      rejected = assert.rejects(pending, { staleAdminRequest: true });
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminLists, next.createAdminLists);
    const current = next.createAdminLists(x.context),
      fresh = current.load();
    x.requests[0].resolve([{ id: 1 }]);
    await rejected;
    assert.equal(x.refresh.stats().foregroundReads, 1);
    assert.deepEqual(x.state.matches, []);
    const rows = [{ id: 2, state: 1, admin: { serverNow: Date.now() + 1000 } }];
    x.requests[1].resolve(rows);
    await fresh;
    assert.equal(x.state.matches, rows);
    assert.equal(x.refresh.stats().foregroundReads, 0);
    assert.equal(x.node("matchRows").children[0].children[0].textContent, "2");
  } finally {
    hot.close();
  }
});

test("operation lists retain original schedule and ticket actions and reject a changed operation kind or identity after reading", async () => {
  const x = fixture(),
    lists = createAdminLists(x.context);
  x.state.tab = "operations";
  x.node("operationKind").value = "schedules";
  const schedule = {
    id: 8,
    enabled: 1,
    timezone: "UTC",
    schedule_kind: "once",
    payload: JSON.stringify({ init_point: 100 }),
  };
  x.replies.set("/schedules", [schedule]);
  await lists.loadOperations();
  const row = x.node("operationRows").children[0];
  await button(row, "停用").work!();
  assert.deepEqual(x.mutations[0], {
    path: "/schedules/8",
    method: "PUT",
    body: { ...schedule, enabled: false, match: { init_point: 100 } },
  });
  x.node("operationKind").value = "tickets";
  const ticket = { id: 9, name: "ticket", num: 10, remain: 8 };
  x.replies.set("/tickets", [ticket, { id: 10, disabled: true }]);
  await lists.loadOperations();
  assert.equal(buttons(x.node("operationRows").children[1]).length, 0);
  await button(x.node("operationRows").children[0], "发放给玩家").work!();
  assert.equal(x.opened.at(-1)?.row, ticket);
  const retained = x.state.operations;
  x.defer();
  const old = lists.loadOperations(),
    rejected = assert.rejects(old, { staleAdminRequest: true });
  x.node("operationKind").value = "awards";
  x.requests[0].resolve([{ id: 99 }]);
  await rejected;
  assert.equal(x.state.operations, retained);
  assert.equal(x.refresh.stats().foregroundReads, 0);
  const identityRead = lists.loadOperations(),
    identityRejected = assert.rejects(identityRead, { staleAdminRequest: true });
  x.changeIdentity();
  x.requests[1].resolve([{ id: 100 }]);
  await identityRejected;
  assert.equal(x.state.operations, retained);
});
