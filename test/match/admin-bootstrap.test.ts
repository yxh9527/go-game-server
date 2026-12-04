import test from "node:test";
import assert from "node:assert/strict";
import { adminBrowser } from "../fixtures/admin-browser.ts";
import type { AdminResponse } from "../fixtures/legacy-match-ui/admin-client-types.ts";

const response = (data: unknown = []): AdminResponse => ({
  ok: true,
  json: async () => ({ code: 0, data }),
});
const deferred = () => {
  let resolve!: (value: AdminResponse) => void;
  const promise = new Promise<AdminResponse>((done) => (resolve = done));
  return { promise, resolve };
};
const stale = (error: unknown) =>
  Boolean(
    error && typeof error === "object" && "staleAdminRequest" in error && error.staleAdminRequest,
  );
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("actual admin page starts without requests and binds editors to the initialized page state", async () => {
  const browser = adminBrowser();
  try {
    assert.equal(browser.requests.length, 0);
    assert.equal(browser.timers.size, 1);
    assert.equal(browser.pageEvents.get("pagehide")?.length, 2);
    assert.match(browser.element("notice").textContent, /输入管理凭证/);
    await browser.element("newBlind").dispatch("click");
    assert.equal(browser.element("blindEditor").classes.has("hide"), false);
    assert.ok(Array.isArray(JSON.parse(browser.element("blindData").value)));
    await browser.element("closeBlind").dispatch("click");
    assert.equal(browser.element("blindEditor").classes.has("hide"), true);
    await browser.element("newMatch").dispatch("click");
    assert.equal(browser.element("matchTitle").textContent, "新建比赛");
    assert.ok(browser.element("matchFields").querySelectorAll("[data-field]").length > 20);
    assert.deepEqual(
      browser.requests.map((request) => request.url),
      ["/admin/v1/tickets", "/admin/v1/blinds", "/admin/v1/awards"],
    );
    assert.equal(browser.element("matchEditor").dataset.loading, "false");
    await browser.element("closeMatch").dispatch("click");
    assert.equal(browser.element("matchEditor").classes.has("hide"), true);
    await browser.element("newOperation").dispatch("click");
    assert.equal(browser.element("operationTitle").textContent, "新增 schedules");
    const scheduledFields = browser.element("scheduleMatchFields").querySelectorAll("[data-field]");
    assert.equal(
      scheduledFields.length,
      browser.element("matchFields").querySelectorAll("[data-field]").length - 1,
    );
    assert.equal(
      scheduledFields.some((field) => field.dataset.field === "start_time"),
      false,
    );
    await browser.element("closeOperation").dispatch("click");
    assert.equal(browser.element("operationEditor").classes.has("hide"), true);
  } finally {
    browser.pagehide();
  }
  assert.equal(browser.timers.size, 0);
});

test("actual page credential events abort old reads, clear editors and never replay accepted mutations", async () => {
  const read = deferred(),
    write = deferred();
  const browser = adminBrowser({
    send: (_url, options) => (options.method === "GET" ? read.promise : write.promise),
  });
  try {
    await browser.element("newBlind").dispatch("click");
    const reading = browser.app.api("/matches"),
      writing = browser.app.api("/matches/8/state", "PUT", { state: 1 });
    const rejectedRead = assert.rejects(reading, stale),
      rejectedWrite = assert.rejects(writing, stale);
    browser.element("token").value = "new-token";
    browser.element("agent").value = "12";
    await browser.element("token").dispatch("input");
    assert.equal(browser.requests[0].options.signal.aborted, true);
    assert.equal(browser.requests[1].options.signal.aborted, false);
    assert.equal(browser.element("blindEditor").classes.has("hide"), true);
    assert.equal(browser.element("matchRows").children.length, 0);
    assert.equal(browser.app.adminRequests.stats().pendingReads, 0);
    read.resolve(response([{ id: 8 }]));
    write.resolve(response({ id: 8 }));
    await Promise.all([rejectedRead, rejectedWrite]);
    assert.equal(browser.requests.length, 2);
    assert.equal(browser.requests[1].options.headers["X-Admin-Token"], "platform-test");
    assert.equal(browser.requests[1].options.headers["X-Agent-Id"], "7");
    assert.equal(browser.requests[1].options.body, JSON.stringify({ state: 1 }));
    browser.setTransport(async () => response());
    await browser.app.api("/matches");
    assert.equal(browser.requests[2].options.headers["X-Admin-Token"], "new-token");
    assert.equal(browser.requests[2].options.headers["X-Agent-Id"], "12");
  } finally {
    read.resolve(response());
    write.resolve(response());
    browser.pagehide();
  }
});

test("pagehide clears the original timer and invalidates pending results without cancelling a mutation", async () => {
  const gate = deferred(),
    browser = adminBrowser({ send: () => gate.promise });
  try {
    const read = assert.rejects(browser.app.api("/matches"), stale);
    const write = assert.rejects(
      browser.app.api("/tickets/4/issue", "POST", { requestId: "original" }),
      stale,
    );
    browser.pagehide();
    browser.pagehide();
    assert.equal(browser.timers.size, 0);
    assert.equal(browser.pageEvents.get("pagehide")?.length, 0);
    assert.equal(browser.requests[0].options.signal.aborted, true);
    assert.equal(browser.requests[1].options.signal.aborted, false);
    gate.resolve(response());
    await Promise.all([read, write]);
    browser.tick();
    await assert.rejects(browser.app.api("/matches"), stale);
    assert.equal(browser.requests.length, 2);
  } finally {
    gate.resolve(response());
    browser.pagehide();
  }
});

test("switching tabs on the actual page prevents an older refresh from replacing the new list", async () => {
  const gate = deferred();
  const browser = adminBrowser({
    send: (url) =>
      url.endsWith("/matches")
        ? gate.promise
        : Promise.resolve(
            response([
              {
                id: 9,
                name: "schedule",
                enabled: 1,
                timezone: "Asia/Shanghai",
                daily_time: "12:00",
              },
            ]),
          ),
  });
  try {
    const oldRefresh = browser.element("refresh").dispatch("click");
    await browser.element("operationsTab").dispatch("click");
    await settle();
    assert.equal(browser.element("operations").classes.has("hide"), false);
    assert.equal(browser.element("matches").classes.has("hide"), true);
    assert.equal(browser.element("operationRows").children.length, 1);
    gate.resolve(response([{ id: 7, championship_name: "stale", state: 0 }]));
    await oldRefresh;
    assert.equal(browser.element("matchRows").children.length, 0);
    assert.equal(browser.element("operationRows").children.length, 1);
    assert.equal(browser.element("notice").textContent, "已更新");
  } finally {
    gate.resolve(response());
    browser.pagehide();
  }
});
