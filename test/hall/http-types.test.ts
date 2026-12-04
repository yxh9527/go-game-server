import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Application } from "express";
import { createApp } from "../../hall/src/create-app";
import { createMatchStore, createRoomStore } from "../../hall/src/store";
import type { GameRuntime } from "../../shared/types";
import type {
  HallHttpRuntime,
  HallHttpRequest,
  HallHttpBody,
  HallHttpProfile,
  HallDevelopmentRecords,
} from "../../hall/src/http-types";
import * as devRecords from "../../cache/hall/record-detail";

function fixture() {
  const errors: unknown[][] = [],
    auth: { token: unknown; userId: number }[] = [],
    store = createMatchStore(),
    roomStore = createRoomStore();
  const runtime: HallHttpRuntime = {
    env: "prod",
    config: {},
    matchStore: store,
    roomStore,
    log: { error: (...values) => errors.push(values) },
    gateway: {
      async authenticate(token, userId) {
        auth.push({ token, userId });
        return { success: token === "issued", userId, message: "original auth denial" };
      },
      async getLoginData() {
        return { agentId: 7, clubId: 7, userName: "original", currency: { symbol: "CNY" } };
      },
    },
    rpc: {
      common: { getBalance: async () => 900 },
      lobby: { listFinanceGames: async () => [], countUnusedTickets: async () => 3 },
    },
  };
  return { runtime, errors, auth, store, roomStore };
}
async function listen(t: TestContext, current: () => Application) {
  const server = http.createServer((req, res) => current()(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return {
    server,
    origin,
    async query(params: Record<string, string>, route = "/api/internal/v1/do") {
      const response = await fetch(origin + route + "?" + new URLSearchParams(params));
      return {
        response,
        body: (await response.json()) as { msgCode: unknown; errMsg: unknown; data: unknown },
      };
    },
  };
}

test("hall HTTP contracts retain unknown caller fields and match actual development module exports", () => {
  const records: HallDevelopmentRecords = devRecords;
  assert.equal(typeof records.getDevHoldemRecordDetail, "function");
  const verify = (request: HallHttpRequest, body: HallHttpBody, profile: HallHttpProfile) => {
    // @ts-expect-error Express does not validate arbitrary query values as numeric IDs.
    const userId: number = request.query.userId;
    // @ts-expect-error POST credentials remain unknown until their original auth boundary.
    const token: string = body.token;
    // @ts-expect-error Remote profile fields are not normalized by a transport response.
    const agentId: number = profile.agentId;
    void userId;
    void token;
    void agentId;
  };
  void verify;
});

test("real typed hall list and detail routes override spoofed agent scope and honor query-over-base64 precedence", async (t) => {
  const f = fixture();
  f.store.replaceMatches([
    { id: 7, agent_id: 7, state: 1, championship_name: "own" },
    { id: 8, agent_id: 8, state: 1, championship_name: "other" },
  ]);
  const app = await createApp(f.runtime as GameRuntime),
    server = await listen(t, () => app);
  const query = {
    op: "35",
    userId: "42",
    token: "issued",
    _matchAgent: "8",
    param: Buffer.from("op=36&userId=999&token=forged&_matchAgent=8").toString("base64"),
  };
  const result = await server.query(query);
  assert.equal(result.body.msgCode, 200);
  assert.deepEqual(
    (result.body.data as { id: number }[]).map((row) => row.id),
    [7],
  );
  assert.deepEqual(f.auth[0], { token: "issued", userId: 42 });
  assert.equal(result.response.headers.get("cache-control"), "no-store");
  const detail = await server.query({ ...query, op: "36", championshipsConfigId: "8" });
  assert.deepEqual(detail.body.data, []);
  assert.equal((await server.query({ ...query, token: "invalid" })).body.msgCode, 401);
  assert.equal((await server.query({ op: "35", userId: "42" })).body.msgCode, 401);
  assert.equal(f.errors.length, 0);
});

test("typed login and wallet routes preserve independent query failures, original denial and credential fields", async (t) => {
  const f = fixture();
  f.runtime.rpc.common.getBalance = async () => {
    throw Error("balance unavailable");
  };
  const app = await createApp(f.runtime as GameRuntime),
    server = await listen(t, () => app);
  const params = { op: "53", userId: "42", token: "issued", openId: "original-open" };
  const result = await server.query(params),
    data = result.body.data as {
      name: string;
      walletAmount: number;
      ticketNums: number;
      userToken: string;
      openId: string;
    };
  assert.equal(data.name, "original");
  assert.equal(data.walletAmount, 0);
  assert.equal(data.ticketNums, 3);
  assert.equal(data.userToken, "issued");
  assert.equal(data.openId, "original-open");
  assert.deepEqual(f.errors[0], ["wallet balance failed", "balance unavailable"]);
  const denied = await server.query({ ...params, token: "invalid" });
  assert.equal((denied.body.data as { userId: number; errMsg: string }).userId, 0);
  assert.equal((denied.body.data as { errMsg: string }).errMsg, "original auth denial");
  assert.equal(f.errors.length, 1);
  f.runtime.rpc.common.getBalance = async () => 700;
  f.runtime.rpc.lobby.countUnusedTickets = async () => {
    throw Error("tickets unavailable");
  };
  const wallet = await server.query({ ...params, op: "54" });
  assert.deepEqual(wallet.body.data, { walletAmount: 700, ticketNums: 0 });
  assert.deepEqual(f.errors[1], ["wallet ticket query failed", "tickets unavailable"]);
});

test("typed HTTP middleware retains preflight, original JSON parse error handling and rejects invalid transfer data before auth", async (t) => {
  const f = fixture(),
    app = await createApp(f.runtime as GameRuntime),
    server = await listen(t, () => app);
  const preflight = await fetch(server.origin + "/api/internal/v1/do", {
    method: "OPTIONS",
    headers: { Origin: "https://caller.example", "Access-Control-Request-Headers": "X-Original" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://caller.example");
  assert.equal(preflight.headers.get("access-control-allow-headers"), "X-Original");
  assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
  const malformed = await fetch(server.origin + "/internal/v1/smart-bet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 500);
  assert.equal((await malformed.json()).msgCode, 500);
  assert.equal(f.errors.length, 1);
  const route = await fetch(server.origin + "/api/internal/v1/game-room-route", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: 42,
      token: "issued",
      roomId: 0,
      mttId: 7,
      domain: "attacker.example",
    }),
  });
  const result = await route.json();
  assert.equal(result.msgCode, 400);
  assert.equal(result.data, null);
  assert.equal(route.headers.get("cache-control"), "no-store");
  assert.equal(f.auth.length, 0);
});

test("hall serves health while a player profile request waits for authentication", async (t) => {
  const f = fixture();
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    started = new Promise<void>((resolve) => (accepted = resolve));
  f.runtime.gateway!.getLoginData = async () => {
    accepted();
    await gate;
    return { agentId: 7, userName: "old request", currency: { symbol: "CNY" } };
  };
  const app = await createApp(f.runtime as GameRuntime);
  try {
    const server = await listen(t, () => app);
    const pending = server.query({ op: "53", userId: "42", token: "issued" });
    await started;
    const health = await (await fetch(server.origin + "/health")).json();
    assert.deepEqual(health.data, { service: "hall", env: "prod", matches: 0, rooms: 0 });
    release();
    const finished = await pending;
    assert.equal(finished.body.msgCode, 200);
    assert.equal((finished.body.data as { name: string }).name, "old request");
    assert.equal(f.auth.length, 1);
    assert.equal(f.runtime.matchStore, f.store);
    assert.equal(f.runtime.roomStore, f.roomStore);
    assert.equal(server.server.listening, true);
    assert.equal(f.errors.length, 0);
  } finally {
    release();
  }
});
