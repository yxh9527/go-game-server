import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Application } from "express";
import { createMemoryStore } from "../../cache/rpc/store";
import type { GameRuntime } from "../../shared/types";
import type {
  MatchAppExports,
  MatchHttpBody,
  MatchHttpRequest,
} from "../../match/src/http-types";
import type { TournamentScheduler } from "../../match/src/scheduler-loop";
import { createApp } from "../../match/src/create-app";

function fixture() {
  const errors: unknown[] = [],
    runtime: GameRuntime & { tournamentLoop?: TournamentScheduler } = {
      env: "dev",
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

test("match serves health and rejects invalid requests while a history request is in flight", async () => {
  const x = fixture();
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
    active = await createApp(x.runtime);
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
    const health = await (await fetch(origin + "/health")).json();
    assert.deepEqual(health.data, { service: "match", env: "dev" });
    const denied = await fetch(origin + "/internal/v1/management/matches?agent_id=7");
    assert.equal(denied.status, 403);
    const page = await fetch(origin + "/admin");
    assert.equal(page.status, 404);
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
    assert.equal(server.listening, true);
    assert.equal(x.errors.length, 0);
  } finally {
    release();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("the tournament scheduler prevents overlapping ticks and continues after completion", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const x = fixture();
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
    await createApp(x.runtime);
    const loop = x.runtime.tournamentLoop!,
      timer = loop.timer;
    const work = loop.work;
    loop.work = async () => {
      calls++;
      accepted();
      await gate;
    };
    t.mock.timers.tick(1000);
    await started;
    assert.equal(loop.busy, true);

    t.mock.timers.tick(3000);
    assert.equal(calls, 1);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(loop.busy, false);
    let nextCalls = 0;
    loop.work = () => {
      nextCalls++;
      return work();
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
  }
});
