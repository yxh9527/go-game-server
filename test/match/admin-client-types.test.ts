import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createAdminRequests } from "../fixtures/legacy-match-ui/admin-requests.ts";
import { createAdminSubmissions } from "../fixtures/legacy-match-ui/admin-submissions.ts";
import { createAdminRefresh } from "../fixtures/legacy-match-ui/admin-refresh.ts";
import type {
  AdminRequestsOptions,
  AdminRequestOptions,
  AdminResponse,
  AdminRefreshTicket,
} from "../fixtures/legacy-match-ui/admin-client-types.ts";

test("admin client contracts retain concrete submission and ticket types while request data defaults to unknown", async () => {
  const client = createAdminRequests({
    identity: () => ({ token: "original", agent: "7" }),
    send: async () => ({ ok: true, json: async () => ({ code: 0, data: { id: 9 } }) }),
  });
  const record = await client.request<{ id: number }>("/matches");
  const id: number = record.id;
  assert.equal(id, 9);
  const submissions = createAdminSubmissions(),
    submitted = submissions.submit("match", async () => ({ saved: 9 }));
  assert.notEqual(submitted, false);
  if (submitted !== false) {
    const value: { saved: number } = await submitted;
    assert.deepEqual(value, { saved: 9 });
  }
  const refresh = createAdminRefresh({
    view: () => ({ tab: "matches" }),
    scope: () => 7,
    assertScope: (_value: number) => {},
    stale: () => Error("stale"),
  });
  const ticket: AdminRefreshTicket<number, { tab: string }> = refresh.foreground();
  assert.equal(ticket.scope, 7);
  const verify = async (options: AdminRequestsOptions): Promise<void> => {
    // @ts-expect-error Header credentials retain their page string values.
    options.identity = () => ({ token: 7, agent: "7" });
    const remote = await client.request("/matches");
    // @ts-expect-error Remote JSON is unknown without an explicit provider contract.
    const remoteId: number = remote.id;
    // @ts-expect-error Refresh scopes retain the caller's actual type.
    ticket.scope = "7";
    // @ts-expect-error Form submissions require a callable operation.
    submissions.submit("match", 42);
    void remoteId;
  };
  void verify;
  client.dispose();
});

test("serialized typed admin factories execute independently and retain mutation locks and credentials across a page identity change", async () => {
  let identity = { token: "original-key", agent: "7" },
    release!: (response: AdminResponse) => void;
  const calls: { url: string; options: AdminRequestOptions }[] = [];
  const context = vm.createContext({
    AbortController,
    setTimeout,
    clearTimeout,
    Promise,
    Error,
    globalThis: { fetch: () => assert.fail("injected transport required") },
  });
  const requests: typeof createAdminRequests = vm.runInContext(
    "(" + createAdminRequests.toString() + ")",
    context,
  );
  const submissions: typeof createAdminSubmissions = vm.runInContext(
    "(" + createAdminSubmissions.toString() + ")",
    context,
  );
  const refreshFactory: typeof createAdminRefresh = vm.runInContext(
    "(" + createAdminRefresh.toString() + ")",
    context,
  );
  const client = requests({
      identity: () => identity,
      send: (url, options) => {
        calls.push({ url, options });
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    }),
    forms = submissions();
  const stale = client.stale(),
    refresh = refreshFactory({
      view: () => "matches",
      scope: () => client.sync(),
      assertScope: client.assertScope,
      stale: () => stale,
    });
  const ticket = refresh.foreground(),
    pending = forms.submit("ticket", () =>
      client.request("/tickets/1/issue", "POST", { requestId: "original", userId: 42, count: 1 }),
    );
  assert.notEqual(pending, false);
  assert.equal(
    forms.submit("ticket", () => assert.fail("locked operation cannot run")),
    false,
  );
  assert.equal(calls.length, 1);
  identity = { token: "replacement-key", agent: "8" };
  client.sync();
  assert.equal(calls[0].options.signal.aborted, false);
  assert.equal(calls[0].options.headers["X-Admin-Token"], "original-key");
  assert.equal(calls[0].options.headers["X-Agent-Id"], "7");
  assert.throws(() => refresh.assertCurrent(ticket), { staleAdminRequest: true });
  release({ ok: true, json: async () => ({ code: 0, data: { issued: 1 } }) });
  if (pending !== false) await assert.rejects(pending, { staleAdminRequest: true });
  assert.equal(forms.stats().pendingForms, 0);
  assert.equal(calls.length, 1);
  client.dispose();
});

test("real request-helper replacement preserves old decode ownership while new reads retain their own controller until completion", async () => {
  const hot = historyFixture([
    fileURLToPath(new URL("../fixtures/legacy-match-ui/admin-requests.ts", import.meta.url)),
  ]);
  let identity = { token: "key", agent: "7" },
    decode!: (value: unknown) => void,
    delivered!: () => void;
  const started = new Promise<void>((resolve) => {
      delivered = resolve;
    }),
    calls: { options: AdminRequestOptions; resolve: (response: AdminResponse) => void }[] = [];
  try {
    hot.write(0);
    const old: typeof import("../fixtures/legacy-match-ui/admin-requests.ts") = await hot.load(
        0,
        0,
      ),
      first = old.createAdminRequests({
        identity: () => identity,
        send: (_url, options) =>
          new Promise((resolve) => {
            calls.push({ options, resolve });
          }),
      });
    const pending = first.request("/matches").catch((error: unknown) => error);
    calls[0].resolve({
      ok: true,
      json: () => {
        delivered();
        return new Promise((resolve) => {
          decode = resolve;
        });
      },
    });
    await started;
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.createAdminRequests, next.createAdminRequests);
    const current = next.createAdminRequests({
      identity: () => identity,
      send: (_url, options) =>
        new Promise((resolve) => {
          calls.push({ options, resolve });
        }),
    });
    identity = { token: "new-key", agent: "8" };
    first.sync();
    const fresh = current.request<{ agent: number }>("/matches");
    decode({ code: 0, data: { agent: 7 } });
    assert.equal(((await pending) as { staleAdminRequest?: unknown }).staleAdminRequest, true);
    assert.equal(first.stats().pendingReads, 0);
    assert.equal(current.stats().pendingReads, 1);
    assert.equal(calls[1].options.signal.aborted, false);
    calls[1].resolve({ ok: true, json: async () => ({ code: 0, data: { agent: 8 } }) });
    assert.deepEqual(await fresh, { agent: 8 });
    assert.equal(current.stats().pendingReads, 0);
    first.dispose();
    current.dispose();
  } finally {
    hot.close();
  }
});
