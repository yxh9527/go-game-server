import { WebSocketServer } from "ws";
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { json } from "node:stream/consumers";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { httpReleases } from "../fixtures/http-releases";
import { createHttpHandlers } from "../../hall/src/http-handlers";
import type { Application } from "express";
import { createApp } from "../../hall/src/create-app";
import { createMatchStore, createRoomStore } from "../../hall/src/store";
import type { GameRuntime, NormalizedHistoryQuery } from "../../shared/types";
import type {
  HallHttpRuntime,
  HallHttpRequest,
  HallHttpBody,
  HallHttpProfile,
  HallDevelopmentRecords,
} from "../../hall/src/types";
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

test("funds and tickets accept the hall's midnight-based 30-day preset through the HTTP route", async (t) => {
  const { runtime } = fixture();
  const reads: NormalizedHistoryQuery[] = [];
  Object.assign(runtime.gateway!, {
    async getUserCenter(query: NormalizedHistoryQuery) {
      reads.push(query);
      return { logs: [{ id: "entry", createTime: query.endTime }], total: 1, paged: true };
    },
  });
  const app = await createApp(runtime as GameRuntime);
  const server = await listen(t, () => app);
  for (const op of ["39", "40"]) {
    const param = Buffer.from(
      "uid=10&clubId=0&pageSize=15&pageNum=1&fromClub=false&startTime=2026-11-29 00:00:00" +
      "&endTime=2026-12-29 12:01:53&type=-1&op=" + op,
    ).toString("base64");
    const { body } = await server.query({ op, userId: "10", token: "issued", param });
    assert.equal(body.msgCode, 200);
    const endTime = Date.UTC(2026, 11, 29, 4, 1, 53);
    assert.deepEqual(body.data, { count: 1, pageNum: 1, logs: [{ id: "entry", createTime: endTime }] });
    const read = reads.at(-1)!;
    assert.equal(read.kind, op === "39" ? "funds" : "tickets");
    assert.equal(read.startTime, Date.UTC(2026, 10, 29, 4, 1, 53));
    assert.equal(read.endTime, endTime);
    assert.equal(read.size, 15);
  }
});

test("op=52 resolves reused room and inning pairs only within the selected instance", async (t) => {
  const { runtime } = fixture();
  const instances = ["42e215ef-0b78-4a36-9cdf-0f23b1427c86", "e16ea9b5-d56e-454d-9049-6553d341b443"];
  const records = instances.map((roomInstanceId, i) => ({
    roomInstanceId, agentId: 7, userId: 10, currency: "CNY", roomType: 50, roomId: 1000001,
    inning: 2, endedAt: Date.now() - 1000, net: i === 0 ? 50 : -100,
  }));
  const cache = new Map<string, string>();
  const bus = {
    getCache: async (key: string) => cache.get(key),
    setCache: async (key: string, value: string) => cache.set(key, value),
  };
  Object.assign(runtime, { bus });
  Object.assign(runtime.gateway!, {
    async getUserCenter(query: NormalizedHistoryQuery) {
      if (!query.roomInstanceId)
        throw Object.assign(new Error("room instance is ambiguous"), { status: 409 });
      return { records: records.filter(row => row.roomInstanceId === query.roomInstanceId) };
    },
  });
  const app = await createApp(runtime as GameRuntime);
  const server = await listen(t, () => app);
  const request = async (roomInstanceId = "") => {
    const raw = "gameRoomId=1000001&currInning=2&inningNum=2&op=52" +
      (roomInstanceId ? "&roomInstanceId=" + roomInstanceId : "");
    const param = Buffer.from(raw).toString("base64");
    return (await server.query({ op: "52", userId: "10", token: "issued", param })).body;
  };
  assert.equal((await request()).msgCode, 409);
  for (const row of records) {
    const result = await request(row.roomInstanceId);
    assert.equal(result.msgCode, 200);
    assert.deepEqual((result.data as { ownScore: number }).ownScore, row.net);
  }
  assert.equal(cache.size, 2);
  assert.equal((await request("invalid")).msgCode, 400);
});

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
    { id: 7, agent_id: 7, state: 1, start_time: Date.now() + 60_000, championship_name: "own" },
    { id: 8, agent_id: 8, state: 1, start_time: Date.now() + 60_000, championship_name: "other" },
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

test("electronic op 38 publishes the catalog and independent hot and new rankings without player history or launch URLs", async (t) => {
  const app = await createApp(fixture().runtime as GameRuntime);
  const server = await listen(t, () => app);
  const list = await server.query({ param: Buffer.from("op=38&gameType=2000").toString("base64") });
  assert.equal(list.body.msgCode, 200);
  type Slot = { platGameId: number; hotSeq?: number; newSeq?: number };
  const groups = list.body.data as { gameType: number; slotList: Slot[] }[];
  assert.equal(groups.length, 1);
  const [{ gameType, slotList }] = groups;
  assert.equal(gameType, 2000);
  const ids = slotList.map((game) => game.platGameId);
  assert.deepEqual(ids.slice(0, 4), [135, 74, 65, 84]);
  const covers = await readdir(new URL("../../static/hall/l01/img/room/dianzi/", import.meta.url));
  assert.deepEqual(
    ids.map((id) => `${id}.webp`).sort(),
    covers.filter((name) => name.endsWith(".webp")).sort(),
  );
  for (const [field, expected] of [
    ["hotSeq", [135, 74, 65, 84, 87, 104, 106, 67, 1312883, 89, 117, 54, 98, 1508783, 75, 1623475]],
    ["newSeq", [117, 104, 48, 1695365, 98, 1543462, 75, 1879752, 85, 67]],
  ] as const) {
    const ranked = slotList
      .filter((game) => game[field] != null)
      .sort((a, b) => a[field]! - b[field]!);
    assert.deepEqual(
      ranked.map((game) => game.platGameId),
      expected,
      field,
    );
  }
  assert.ok(slotList.every((game) => !("playedSeq" in game) && !("gameUrl" in game)));

  const entry = await server.query({
    op: "45",
    gameType: "2000",
    roomType: "2000",
    playMode: "135",
  });
  assert.notEqual(entry.body.msgCode, 200);
  assert.equal(entry.body.data, null);
});

test("production op45 only returns the issuer's original game URL for an authenticated player", async (t) => {
  const f = fixture();
  const app = await createApp(f.runtime as GameRuntime);
  const server = await listen(t, () => app);
  const params = { op: "45", gameType: "2000", playMode: "48", userId: "42", token: "issued" };
  const unavailable = await server.query(params);
  assert.equal(unavailable.body.msgCode, 503);
  assert.equal(unavailable.body.data, null);
  const signed = "https://games.example/48/index.html?or=%2f%2fgames.example&a=x%20y&a=z";
  const calls: number[][] = [];
  f.runtime.gateway!.getSlotsGameUrl = async (userId, gameId) => {
    calls.push([userId, gameId]);
    return signed;
  };
  assert.equal((await server.query({ ...params, token: "invalid" })).body.msgCode, 401);
  assert.equal((await server.query({ ...params, playMode: "999" })).body.msgCode, 404);
  const result = await server.query(params);
  assert.deepEqual(calls, [[42, 48]]);
  assert.deepEqual(result.body.data, { gameUrl: signed });
  assert.equal(result.response.headers.get("cache-control"), "no-store");
  f.runtime.gateway!.getSlotsGameUrl = async () => "/missing-origin";
  assert.equal((await server.query(params)).body.msgCode, 502);
});

test("development electronic op45 returns a local captured-shell gameUrl", async (t) => {
  const f = fixture();
  f.runtime.env = "dev";
  const app = await createApp(f.runtime as GameRuntime);
  const server = await listen(t, () => app);
  const entry = await server.query({
    op: "45",
    gameType: "2000",
    roomType: "2000",
    playMode: "135",
    userId: "42",
    clubId: "7",
  });
  assert.equal(entry.body.msgCode, 200, JSON.stringify(entry.body));
  const data = entry.body.data;
  assert.ok(
    data && typeof data === "object" && "gameUrl" in data && typeof data.gameUrl === "string",
  );
  const gameUrl = new URL(data.gameUrl);
  assert.equal(gameUrl.origin, server.origin);
  assert.equal(gameUrl.pathname, "/135/index.html");
  assert.equal(gameUrl.searchParams.get("or"), `//${new URL(server.origin).host}`);
  assert.equal(gameUrl.searchParams.get("btt"), "2");
  assert.equal(gameUrl.searchParams.get("ot"), "local");
  assert.equal(gameUrl.searchParams.get("uid"), "42");
  assert.equal(
    (await server.query({ op: "45", gameType: "2000", roomType: "2000", playMode: "999" })).body
      .msgCode,
    404,
  );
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
  const timings = result.response.headers.get("server-timing")!;
  for (const phase of ["auth", "profile", "balance", "tickets", "total"])
    assert.ok(timings.includes(phase + ";dur="));
  assert.equal(timings.includes("issued"), false);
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

test("the advertised hall line resolves to a reachable uncached latency probe", async (t) => {
  const app = await createApp(fixture().runtime as GameRuntime);
  const { origin } = await listen(t, () => app);
  const list = await (await fetch(origin + "/api/open/line/list")).json();
  assert.equal(list.msgCode, 200);
  const base = new URL(list.data[0].url, origin);
  assert.equal(base.origin, origin);
  const ping = await fetch(base.href + "/open/line/ping");
  assert.equal(ping.status, 204);
  assert.equal(ping.headers.get("cache-control"), "no-store");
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

test("hall publishes and rolls back on one listener without disturbing an admitted login or reloading metadata", async (t) => {
  const f = fixture();
  let metadataReads = 0;
  f.runtime.rpc.lobby.listAwards = async () => {
    metadataReads++;
    return [{ id: 1, name: "boot" }];
  };
  const publish = httpReleases(t, async (_id, entry) => {
    assert.equal(entry, "hall/src/http-handlers.ts");
    return {
      async createHttpHandlers(...args: Parameters<typeof createHttpHandlers>) {
        const router = express.Router();
        router.get("/api/internal/v1/do", (_req, res) => {
          res.json({ msgCode: 200, data: { name: args[0].matchStore.getAward(1)?.name } });
        });
        return router.use(await createHttpHandlers(...args));
      },
    };
  });
  let release!: () => void, accepted!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    started = new Promise<void>((resolve) => (accepted = resolve));
  let first = true;
  f.runtime.gateway!.getLoginData = async () => {
    if (first) {
      first = false;
      accepted();
      await gate;
    }
    return { agentId: 7, userName: "old request", currency: { symbol: "CNY" } };
  };
  const app = await createApp(f.runtime as GameRuntime);
  try {
    const server = await listen(t, () => app);
    const pending = server.query({ op: "53", userId: "42", token: "issued" });
    await started;
    f.store.replaceMetadata({ awards: [{ id: 1, name: "live award" }] });
    await publish("v2");
    const switched = await server.query({ op: "53", userId: "42", token: "issued" });
    assert.deepEqual(switched.body.data, { name: "live award" });
    const health = await (await fetch(server.origin + "/health")).json();
    assert.deepEqual(health.data, { service: "hall", env: "prod", matches: 0, rooms: 0 });
    release();
    const finished = await pending;
    assert.equal(finished.body.msgCode, 200);
    assert.partialDeepStrictEqual(finished.body.data, { name: "old request" });
    assert.equal(f.auth.length, 1);
    await publish("base");
    const rolledBack = await server.query({ op: "53", userId: "42", token: "issued" });
    assert.deepEqual(rolledBack.body.data, finished.body.data);
    assert.equal(f.auth.length, 2);
    assert.equal(metadataReads, 1);
    assert.equal(f.store.getAward(1)?.name, "live award");
    assert.equal(f.errors.length, 0);
  } finally {
    release();
  }
});

test("publishing while a JSON upload is incomplete cannot change that request's handler", async (t) => {
  const f = fixture();
  const publish = httpReleases(t, async () => ({
    async createHttpHandlers(...args: Parameters<typeof createHttpHandlers>) {
      const router = express.Router();
      router.post("/api/internal/v1/game-room-route", (req, res) => {
        res.json({ release: "B", roomId: req.body.roomId });
      });
      return router.use(await createHttpHandlers(...args));
    },
  }));
  const app = await createApp(f.runtime as GameRuntime);
  const { origin, server } = await listen(t, () => app);
  const target = origin + "/api/internal/v1/game-room-route";
  const headers = { "Content-Type": "application/json" };
  const receivedHeaders = once(server, "request");
  const completed = Promise.withResolvers<unknown>();
  const upload = http.request(target, { method: "POST", headers }, (response) => {
    json(response).then(completed.resolve, completed.reject);
  });
  upload.on("error", completed.reject);
  upload.write('{"roomId":');
  try {
    await receivedHeaders;
    await publish("B");
    const health = await (await fetch(origin + "/health")).json();
    assert.equal(health.data.service, "hall");
    const current = await fetch(target, { method: "POST", headers, body: '{"roomId":23}' });
    assert.deepEqual(await current.json(), { release: "B", roomId: 23 });
    upload.end("23}");
    assert.partialDeepStrictEqual(await completed.promise, { msgCode: 400 });
  } finally {
    upload.destroy();
    await completed.promise.catch(() => {});
  }
});

test("op 53 waits for authentication, then starts independent reads together", async (t) => {
  const f = fixture();
  const calls: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  async function observe(name: string) {
    calls.push(name);
    if (calls.length === 3) started();
    await blocked;
  }
  f.runtime.gateway!.getLoginData = async () => {
    await observe("profile");
    return { agentId: 7, userName: "owner" };
  };
  f.runtime.rpc.common.getBalance = async () => { await observe("balance"); return 900; };
  f.runtime.rpc.lobby.countUnusedTickets = async () => { await observe("tickets"); return 3; };
  const app = await createApp(f.runtime as GameRuntime), server = await listen(t, () => app);
  const params = { op: "53", userId: "42", token: "issued" };
  await server.query({ ...params, token: "invalid" });
  assert.deepEqual(calls, []);
  const pending = server.query(params);
  const timer = setTimeout(release, 3000);
  try {
    await Promise.race([ready, blocked]);
    assert.deepEqual(calls.sort(), ["balance", "profile", "tickets"]);
  } finally {
    clearTimeout(timer);
    release();
    await pending;
  }
  assert.equal((await pending).body.msgCode, 200);
});

test("op=53 returns one verified offline room on its original node, without allocating", async (t) => {
  const f = fixture();
  const calls: string[] = [];
  const original = {
    roomId: 700009,
    roomType: 19,
    gameRoomConfigId: 70,
    playMode: 1,
    domain: "ignored.invalid",
    hand: [12, 15],
  };
  const answers: unknown[][] = [[], [original]];
  let hang = false;
  const nodes: import("../../shared/types").GameServerNode[] = [];
  f.runtime.config.game_servers = nodes;
  for (const slot of [0, 1]) {
    const node = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(node, "listening");
    t.after(() => {
      for (const socket of node.clients) socket.terminate();
      node.close();
    });
    nodes.push({
      id: "gs-" + slot,
      slot,
      address: "127.0.0.1:" + (node.address() as AddressInfo).port,
      public_ws_url: "ws://gs-" + slot + ".example:1234",
      public_hundred_ws_url: "ws://gs-" + slot + ".example:1234/hundred",
    });
    node.on("connection", (ws) =>
      ws.on("message", (raw) => {
        const request = JSON.parse(String(raw));
        calls.push(request.action);
        assert.equal(request.userId, 42);
        assert.equal(request.token, "issued");
        if (hang && slot === 1) return;
        ws.send(
          JSON.stringify({
            type: "room-pool-result",
            instanceId: "gs-" + slot,
            code: 200,
            data: answers[slot],
          }),
        );
      }),
    );
  }
  f.roomStore.replace([
    {
      game_room_config_id: 70,
      room_type: 19,
      game_type: 19,
      game_number: 91019,
      state: 1,
      small_blind: 10,
      big_blind: 20,
      carry_min: 500,
      play_mode: 0,
    },
  ]);
  f.runtime.rpc.lobby.listFinanceGames = async () => [
    { number: 91019, gameType: 19, roomType: 19, symbol: "dzpk", state: 1, isFrozen: 0 },
  ];
  const app = await createApp(f.runtime as GameRuntime);
  const server = await listen(t, () => app);
  const login = async (params: Record<string, string> = {}) => {
    const response = await server.query({ op: "53", userId: "42", token: "issued", ...params });
    assert.equal(response.body.msgCode, 200);
    return (response.body.data as { roomInfo?: Record<string, unknown> }).roomInfo;
  };
  assert.equal(await login({ token: "invalid" }), undefined);
  assert.deepEqual(calls, []);
  const room = await login();
  assert.equal(room.roomId, 700009);
  assert.equal(room.roomIndex, 9);
  assert.equal(room.domain, "gs-1.example:1234");
  assert.equal(room.shield, room.domain);
  assert.equal(room.hand, undefined);
  assert.equal(room.playMode, 1);
  assert.equal(await login({ roomId: "700111" }), undefined);
  answers[0] = [original];
  assert.equal(await login(), undefined);
  answers[0] = [];
  answers[1] = [];
  assert.equal(await login(), undefined);
  answers[1] = [{ roomId: 650001, roomType: 101, playMode: 0, mttId: 99 }];
  assert.equal(await login(), undefined);
  f.store.replaceMatches([{ id: 99, agent_id: 7, state: 2 }]);
  f.store.replacePlayers([{ match_id: 99, player_id: 42, room_id: 650001 }]);
  assert.equal((await login()).mttId, 99);
  f.store.replaceMatches([
    { id: 99, agent_id: 7, state: 2, game_server_instance_id: "distributed" },
  ]);
  f.store.replaceTables([{ match_id: 99, room_id: 650001, gameServerId: "gs-0" }]);
  assert.equal(await login(), undefined);
  f.store.replaceTables([{ match_id: 99, room_id: 650001, gameServerId: "gs-1" }]);
  assert.equal((await login()).mttId, 99);
  f.store.replacePlayers([{ match_id: 99, player_id: 42, room_id: 650002 }]);
  assert.equal(await login(), undefined);
  hang = true;
  assert.equal(await login(), undefined);
  assert.ok(calls.every((method) => method === "resume-seat"));
});

test("op 35 hides stale daily signups without deleting history or relying on a new snapshot", async (t) => {
  let now = Date.parse("2026-12-31T13:00:11+08:00");
  t.mock.method(Date, "now", () => now);
  const { runtime, store } = fixture();
  const daily = (id: number, date: string, state = 1) => ({
    id, agent_id: 7, state, start_time: Date.parse(date + "T12:00:00+08:00"),
  });
  store.replaceMatches([
    daily(6, "2026-12-29", 3), daily(7, "2026-12-29", 4),
    daily(8, "2026-12-30"), daily(9, "2026-12-31"), daily(10, "2027-01-01"),
  ]);
  const app = await createApp(runtime as GameRuntime);
  const server = await listen(t, () => app);
  const list = async () => {
    const { body } = await server.query({ op: "35", userId: "42", token: "issued" });
    assert.equal(body.msgCode, 200);
    return (body.data as { id: number }[]).map((row) => row.id);
  };
  assert.deepEqual(await list(), [10]);
  now = Date.parse("2027-01-01T12:00:00+08:00");
  assert.deepEqual(await list(), []);
  assert.equal(store.listMatches().length, 5);
  store.applyEnvelope({ event: "match_snapshot", data: { match: daily(10, "2027-01-01", 2) } });
  assert.deepEqual(await list(), [10]);
});
