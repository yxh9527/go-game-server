import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type WebSocket from "ws";
import { matchRequest } from "../../hall/src/match-client";
import { requestFairCode } from "../../hall/src/fair-code";
import { smartBetRequest, smartBetResponse } from "../../hall/src/smart-bet";
import type {
  HallMatchForwardRuntime,
  HallSmartParams,
  HallSmartMarket,
  HallPoolRuntime,
} from "../../hall/src/types";

async function sockets(
  t: TestContext,
  respond: (socket: WebSocket, body: Record<string, unknown>) => void,
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 }),
    requests: Record<string, unknown>[] = [];
  await new Promise<void>((resolve) => server.once("listening", resolve));
  server.on("connection", (socket) =>
    socket.on("message", (raw) => {
      const body = JSON.parse(raw.toString()) as Record<string, unknown>;
      requests.push(body);
      respond(socket, body);
    }),
  );
  t.after(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => resolve());
      }),
  );
  const runtime: HallPoolRuntime = {
    config: { game_server: "127.0.0.1:" + (server.address() as AddressInfo).port },
  };
  return { runtime, requests };
}
async function matchServer(
  t: TestContext,
  respond: (response: http.ServerResponse, body: Record<string, unknown>) => void,
) {
  const requests: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as Record<string, unknown>;
    requests.push(body);
    respond(res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { requests, address: "http://127.0.0.1:" + (server.address() as AddressInfo).port };
}
const smart = (body: Record<string, unknown>, bizType = 0): HallSmartParams => ({
  userId: "42",
  userToken: "signed-original",
  roomType: "58",
  bizType: String(bizType),
  bizParam: JSON.stringify({ roomType: 58, strategy: "FIXED", ...body }),
});

test("forwarding contracts keep request and remote fields unknown while native fallback lists have concrete shapes", async () => {
  const response = smartBetResponse(smart({ reqType: 0 }));
  assert.ok(response.data && "overview" in response.data);
  const market: HallSmartMarket = response.data;
  const count: number = market.overview.participantCount;
  assert.equal(count, 0);
  assert.equal((await requestFairCode({}, {})).msgCode, 400);
  const verify = async () => {
    // @ts-expect-error Native business JSON is accepted as unknown input, not a validated string.
    const encoded: string = smart({}).bizParam;
    const proof = await requestFairCode({}, {});
    // @ts-expect-error A successful forwarding wrapper does not decode proof data.
    const cards: number[] = proof.data.pokerList;
    const remote = await matchRequest({ config: {} }, {});
    // @ts-expect-error The raw match response is not a validated snapshot array.
    const snapshots: unknown[] = remote;
    // @ts-expect-error Match mutations use existing protocol action names.
    await matchRequest({ config: {} }, {}, "restart-tournament");
    void encoded;
    void cards;
    void snapshots;
  };
  void verify;
});

test("match forwarding preserves payment conversion, metadata order, snapshot identity and original error codes", async (t) => {
  let reply: unknown = {
      code: 0,
      metadata: { awards: [{ id: 1 }] },
      data: [{ sequence: 3, match: { id: 9 }, extension: { retained: true } }],
    },
    status = 200;
  const server = await matchServer(t, (res) => {
    res.statusCode = status;
    res.end(JSON.stringify(reply));
  });
  const events: { event: string; data: unknown }[] = [],
    runtime: HallMatchForwardRuntime = {
      env: "dev",
      config: { match_server: server.address },
      matchStore: {
        replaceMetadata: (metadata) => events.push({ event: "metadata", data: metadata }),
        applyEnvelope: (envelope) => events.push(envelope),
      },
    };
  const params = { userId: "42", userToken: "original", championshipsConfigId: "9", type: "1" };
  const snapshots = await matchRequest(runtime, params, "register");
  assert.deepEqual(server.requests[0], {
    action: "register",
    matchId: 9,
    userId: 42,
    token: "original",
    paymentType: 1,
  });
  assert.deepEqual(
    events.map((event) => event.event),
    ["metadata", "match_snapshot"],
  );
  assert.equal(events[1].data, (snapshots as unknown[])[0]);
  events.length = 0;
  runtime.env = "prod";
  await matchRequest(runtime, { ...params, token: "issued" }, "unregister");
  assert.deepEqual(server.requests[1], {
    action: "unregister",
    matchId: 9,
    userId: 42,
    token: "issued",
  });
  assert.equal(events[0].event, "match_snapshot");
  await matchRequest(runtime, { userId: 42, token: "issued", championshipsConfigId: 9 }, "reenter");
  assert.equal(server.requests[2].paymentType, 2);
  const before = events.length;
  for (const error of [
    { code: 403, msg: "denied" },
    { code: "0", msg: "string code" },
  ]) {
    reply = error;
    await assert.rejects(
      matchRequest(runtime, params, "register"),
      error.code === 403 ? { code: 403, message: "denied" } : { code: "0", message: "string code" },
    );
  }
  status = 503;
  reply = { code: 0 };
  await assert.rejects(matchRequest(runtime, params), { code: 503 });
  assert.equal(events.length, before);
  assert.equal(server.requests.length, 6);
});

test("fixed smart actions forward original fields and credentials once while native fallback and invalid actions never reach the socket", async (t) => {
  let code: unknown = 200;
  const server = await sockets(t, (socket) =>
    socket.send(
      JSON.stringify({
        type: "room-pool-result",
        code,
        error: "remote rejected",
        data: { original: true },
      }),
    ),
  );
  const requests = [
    smart({ reqType: 1 }),
    smart({ reqType: 1, taskId: "task" }),
    ...[1, 2, 3].map((operateType) => smart({ operateType, extension: { kept: true } }, 1)),
  ];
  for (const params of requests)
    assert.equal((await smartBetRequest(server.runtime, params)).msgCode, 200);
  assert.deepEqual(
    server.requests.map((request) => (request.request as Record<string, unknown>).action),
    ["list", "detail", "create", "stop", "delete"],
  );
  const creation = server.requests[2];
  assert.equal(creation.userId, 42);
  assert.equal(creation.token, "signed-original");
  assert.deepEqual((creation.request as Record<string, unknown>).extension, { kept: true });
  assert.equal((await smartBetRequest(server.runtime, smart({ reqType: 0 }))).msgCode, 200);
  assert.equal(
    (await smartBetRequest(server.runtime, smart({ strategy: "GOOD_ROAD", reqType: 1 }))).msgCode,
    200,
  );
  assert.equal((await smartBetRequest(server.runtime, smart({ operateType: 99 }, 1))).msgCode, 400);
  assert.equal(server.requests.length, 5);
  code = 403;
  const denied = await smartBetRequest(server.runtime, smart({ operateType: 1 }, 1));
  assert.equal(denied.msgCode, 403);
  assert.equal(denied.errMsg, "remote rejected");
  assert.equal(denied.data, null);
  assert.equal(server.requests.length, 6);
});

test("fair-code forwarding rejects invalid identity before transport and retains the original numeric error whitelist", async (t) => {
  let code: unknown = 200;
  const server = await sockets(t, (socket) =>
    socket.send(
      JSON.stringify({
        type: "room-pool-result",
        code,
        error: "proof rejected",
        data: { unvalidated: ["original"] },
      }),
    ),
  );
  const params = {
    userId: "42",
    userToken: "signed-original",
    gameRoomId: "700000",
    currentInning: "1",
    roomType: "19",
  };
  for (const patch of [{ userId: 0 }, { currentInning: 0 }, { gameRoomId: 1.5 }, { userToken: "" }])
    assert.equal((await requestFairCode(server.runtime, { ...params, ...patch })).msgCode, 400);
  assert.equal(server.requests.length, 0);
  const valid = await requestFairCode(server.runtime, params);
  assert.deepEqual(valid.data, { unvalidated: ["original"] });
  assert.deepEqual(server.requests[0], {
    type: "room-pool",
    action: "fair-code",
    userId: 42,
    token: "signed-original",
    gameRoomId: 700000,
    currentInning: 1,
    roomType: 19,
  });
  for (const next of [400, 401, 403, 404, 409, "401"]) {
    code = next;
    const result = await requestFairCode(server.runtime, params);
    assert.equal(result.msgCode, typeof next === "number" && next !== 409 ? next : 503);
    assert.equal(result.errMsg, "proof rejected");
    assert.equal(result.data, null);
  }
  assert.equal(server.requests.length, 7);
});

test("native replay without room type reaches the fixed hundred owner", async (t) => {
  const reply = (socket: WebSocket, data: unknown) =>
    socket.send(JSON.stringify({ type: "room-pool-result", code: 200, data }));
  const owner = await sockets(t, (socket, request) => {
    reply(socket, request.action === "list" ? [] : { notarizationCode: "verified-shoe" });
  });
  const address = owner.runtime.config!.game_server!;
  const first = await sockets(t, (socket, request) => {
    reply(socket, request.action === "hundred-owner" ? { id: "owner", slot: 1, address } : []);
  });
  first.runtime.config!.game_servers = [
    { id: "first", slot: 0, address: first.runtime.config!.game_server! },
    { id: "owner", slot: 1, address },
  ];
  const proof = await requestFairCode(first.runtime, {
    userId: 42, token: "signed-original", gameRoomId: 1400001, currentInning: 14,
  });
  assert.deepEqual(proof.data, { notarizationCode: "verified-shoe" });
  assert.deepEqual(first.requests.map(({ action }) => action), ["list", "hundred-owner"]);
  assert.deepEqual(owner.requests.map(({ action }) => action), ["list", "fair-code"]);
});

test("concurrent match forwarding preserves credentials and applies each returned snapshot once", async (t) => {
  let release!: () => void, arrived!: () => void;
  const accepted = new Promise<void>((resolve) => (arrived = resolve));
  const server = await matchServer(t, (res, request) => {
    if (request.token === "old-token") {
      release = () =>
        res.end(JSON.stringify({ code: 0, data: [{ match: { id: 9 }, sequence: 1 }] }));
      arrived();
    } else res.end(JSON.stringify({ code: 0, data: [{ match: { id: 9 }, sequence: 2 }] }));
  });
  const events: { event: string; data: unknown }[] = [],
    sink = { applyEnvelope: (envelope: { event: string; data: unknown }) => events.push(envelope) },
    runtime: HallMatchForwardRuntime = {
      env: "prod",
      config: { match_server: server.address },
      matchStore: sink,
    };
  const pending = matchRequest(
    runtime,
    { userId: 42, token: "old-token", championshipsConfigId: 9 },
    "register",
  );
  await accepted;
  await matchRequest(runtime, { userId: 42, token: "new-token", championshipsConfigId: 9 });
  release();
  await pending;
  assert.equal(runtime.matchStore, sink);
  assert.deepEqual(
    events.map((event) => (event.data as { sequence: number }).sequence),
    [2, 1],
  );
  assert.deepEqual(
    server.requests.map((request) => request.token),
    ["old-token", "new-token"],
  );
  assert.equal(server.requests.length, 2);
});
