import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Application } from "express";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { createMemoryStore } from "../../cache/rpc/store.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type {
  MatchAppExports,
  MatchHttpBody,
  MatchHttpRequest,
} from "../../match/src/http-types.ts";
import type { TournamentScheduler } from "../../match/src/scheduler-loop.ts";

function fixture() {
  const errors: unknown[] = [],
    runtime: GameRuntime & { tournamentLoop?: TournamentScheduler } = {
      env: "dev",
      hotVersion: "http-old",
      config: { tournament_scheduler: false, admin_token: "platform" },
      store: createMemoryStore(),
      bus: { publish: async () => {} },
      log: {
        error: (error: unknown) => {
          errors.push(error);
        },
      },
      rpc: {
        gateway: {
          authenticate: async (_token: string, uid: number) => ({ success: true, userId: uid }),
          getLoginData: async () => ({
            agentId: 7,
            userName: "original player",
            currency: { symbol: "CNY" },
          }),
        },
      },
    };
  return { runtime, errors };
}

test("match HTTP contracts retain unknown request values and require concrete application exports", () => {
  const verify = (
    body: MatchHttpBody,
    request: MatchHttpRequest,
    module: MatchAppExports,
  ): void => {
    // @ts-expect-error JSON payment selectors are not normalized by Express.
    const payment: number = body.paymentType;
    // @ts-expect-error Admin match rows retain their numeric stored IDs.
    request.adminMatch = { id: "9" };
    // @ts-expect-error Entry modules must return an Express application.
    module.createApp = async () => 42;
    void payment;
  };
  void verify;
  assert.equal(typeof http.createServer, "function");
});

test("real HTTP app replacement keeps one resident listener, lets old requests finish and preserves original error and auth responses", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/create-app.ts", import.meta.url)),
    ]),
    x = fixture();
  let active!: Application, release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  x.runtime.rpc!.gateway!.getLoginData = async () => {
    accepted();
    await gate;
    return { agentId: 7, currency: { symbol: "CNY" } };
  };
  const server = http.createServer((request, response) => active(request, response));
  try {
    hot.write(0);
    const old: MatchAppExports = await hot.load(0, 0);
    active = await old.createApp(x.runtime);
    const previous = active;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const pending = fetch(origin + "/internal/v1/tournament", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "history",
        userId: 42,
        token: "valid",
        query: { kind: "matches", startTime: 0, endTime: 1 },
      }),
    });
    await started;
    x.runtime.hotVersion = "http-new";
    hot.write(1);
    const next: MatchAppExports = await hot.load(0, 1);
    assert.notEqual(old.createApp, next.createApp);
    active = await next.createApp(x.runtime);
    assert.equal((await (await fetch(origin + "/health")).json()).data.hotVersion, "http-new");
    const denied = await fetch(origin + "/admin/v1/matches?agent_id=7");
    assert.equal(denied.status, 403);
    const page = await fetch(origin + "/admin");
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    release();
    const completed = await pending;
    assert.equal(completed.status, 200);
    assert.equal(completed.headers.get("cache-control"), "no-store");
    assert.deepEqual((await completed.json()).data, { matches: [], totalScore: 0 });
    const invalid = await fetch(origin + "/internal/v1/tournament", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "register",
        userId: 42,
        token: "valid",
        matchId: 9,
        paymentType: "2",
      }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, 400);
    const malformed = await fetch(origin + "/internal/v1/tournament", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid json",
    });
    assert.equal(malformed.status, 400);
    active = previous;
    assert.equal((await (await fetch(origin + "/health")).json()).data.hotVersion, "http-old");
    assert.equal(server.listening, true);
    assert.equal(x.errors.length, 0);
  } finally {
    release();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    hot.close();
  }
});

test("real HTTP app replacement retains the original busy scheduler and timer while updating the next business callback", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/create-app.ts", import.meta.url)),
    ]),
    x = fixture();
  x.runtime.config!.tournament_scheduler = true;
  let release!: () => void,
    accepted!: () => void,
    calls = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      accepted = resolve;
    });
  try {
    hot.write(0);
    const old: MatchAppExports = await hot.load(0, 0);
    await old.createApp(x.runtime);
    const loop = x.runtime.tournamentLoop!,
      timer = loop.timer;
    loop.work = async () => {
      calls++;
      accepted();
      await gate;
    };
    t.mock.timers.tick(1000);
    await started;
    assert.equal(loop.busy, true);
    x.runtime.hotVersion = "scheduler-new";
    hot.write(1);
    const next: MatchAppExports = await hot.load(0, 1);
    await next.createApp(x.runtime);
    assert.equal(x.runtime.tournamentLoop, loop);
    assert.equal(loop.timer, timer);
    assert.equal(loop.busy, true);
    t.mock.timers.tick(3000);
    assert.equal(calls, 1);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(loop.busy, false);
    const nextWork = loop.work;
    let nextCalls = 0;
    loop.work = () => {
      nextCalls++;
      return nextWork();
    };
    t.mock.timers.tick(1000);
    for (let turn = 0; turn < 20 && loop.busy; turn++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(nextCalls, 1);
    assert.equal(loop.busy, false);
    assert.equal(loop.timer, timer);
  } finally {
    release();
    if (x.runtime.tournamentLoop?.timer) clearInterval(x.runtime.tournamentLoop.timer);
    hot.close();
  }
});
