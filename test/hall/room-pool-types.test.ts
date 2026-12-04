import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { requestRoomPool } from "../../hall/src/room-pool.ts";
import type {
  HallPoolRuntime,
  HallPoolRoom,
  HallPoolResults,
} from "../../hall/src/room-pool-types.ts";
import type { GameServerNode } from "../../shared/types.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

const room: HallPoolRoom = {
  roomId: 700001,
  roomType: 19,
  roomIndex: 1,
  gameRoomConfigId: 70,
  playMode: 0,
  totalPeople: 2,
  maxPeople: 7,
};
const account = { userId: "42", token: "original-token" },
  selection = { gameRoomConfigId: 70, roomType: 19, roomIndex: 0 };
type Request = Record<string, unknown>;
async function node(
  t: TestContext,
  id: string,
  slot: number,
  handle: (request: Request, socket: WebSocket) => void,
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 }),
    requests: Request[] = [];
  await new Promise<void>((resolve) => server.once("listening", resolve));
  server.on("connection", (socket) =>
    socket.on("message", (raw) => {
      const request = JSON.parse(raw.toString()) as Request;
      requests.push(request);
      handle(request, socket);
    }),
  );
  t.after(
    () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  );
  const address = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const config: GameServerNode = {
    id,
    slot,
    address,
    public_ws_url: "ws://public.example/" + id,
    public_hundred_ws_url: "ws://public.example/" + id + "/hundred",
  };
  return { config, requests };
}
function send(socket: WebSocket, data: unknown, instanceId?: string) {
  socket.send(
    JSON.stringify({
      type: "room-pool-result",
      code: 200,
      ...(instanceId ? { instanceId } : {}),
      data,
    }),
  );
}

test("room-pool action contracts preserve provider projections and leave unvalidated history and extension fields unknown", async (t) => {
  const server = await node(t, "typed", 0, (request, socket) =>
    send(
      socket,
      request.action === "list"
        ? [room]
        : request.action === "wallet"
          ? { walletAmount: "123" }
          : { ...room, extension: { retained: true } },
    ),
  );
  const runtime: HallPoolRuntime = { config: { game_servers: [server.config] } };
  const allocation = await requestRoomPool(runtime, account, "allocate", selection),
    id: number = allocation.roomId;
  assert.equal(id, 700001);
  assert.deepEqual(allocation.extension, { retained: true });
  assert.equal(
    allocation.gameServerId,
    undefined,
    "single-node fast path preserves the original payload",
  );
  const rows: HallPoolResults["list"] = await requestRoomPool(runtime, account, "list");
  assert.equal(rows[0].roomId, id);
  const wallet = await requestRoomPool(runtime, account, "wallet");
  assert.equal(wallet.walletAmount, "123");
  const verify = async () => {
    // @ts-expect-error Actions must use the existing internal protocol names.
    await requestRoomPool(runtime, account, "new-room-protocol");
    // @ts-expect-error Allocation IDs come from the numeric provider projection.
    const wrongId: string = allocation.roomId;
    // @ts-expect-error Extension JSON has no inferred trusted structure.
    const trusted: boolean = allocation.extension.retained;
    const history = await requestRoomPool(runtime, account, "user-center");
    // @ts-expect-error A successful transport does not validate historical data.
    const records: unknown[] = history.records;
    void wrongId;
    void trusted;
    void records;
  };
  void verify;
  assert.equal(server.requests[0].userId, 42);
  assert.equal(server.requests[0].token, "original-token");
});

test("room-pool transport rejects malformed, wrong-instance and remote failures without changing error codes or retrying", async (t) => {
  let wire = "not json";
  const server = await node(t, "guarded", 0, (_request, socket) => socket.send(wire));
  const runtime: HallPoolRuntime = { config: { game_servers: [server.config] } };
  for (const next of [
    "not json",
    JSON.stringify(null),
    JSON.stringify({ type: "other", code: 200 }),
    JSON.stringify({ type: "room-pool-result", instanceId: "another", code: 200, data: room }),
  ]) {
    wire = next;
    await assert.rejects(requestRoomPool(runtime, account, "allocate", selection), { code: 503 });
  }
  wire = JSON.stringify({ type: "room-pool-result", code: 409, error: "original missing table" });
  await assert.rejects(requestRoomPool(runtime, account, "allocate", selection), {
    code: 409,
    message: "original missing table",
  });
  wire = JSON.stringify({ type: "room-pool-result", code: "200", error: "string code" });
  await assert.rejects(requestRoomPool(runtime, account, "list"), {
    code: "200",
    message: "string code",
  });
  assert.equal(server.requests.length, 6);
  assert.ok(
    server.requests.every(
      (request) => request.type === "room-pool" && request.token === "original-token",
    ),
  );
});

test("existing carry returns its original owner before placement and unresolved or different pools cannot allocate", async (t) => {
  let carry: unknown = {
    ...room,
    gameServerId: "second",
    hundredDomain: "original-hundred.example",
  };
  const first = await node(t, "first", 0, (request, socket) => {
    assert.equal(request.action, "carry-room");
    send(socket, null, "first");
  });
  const second = await node(t, "second", 1, (request, socket) => {
    assert.equal(request.action, "carry-room");
    send(socket, carry, "second");
  });
  const runtime: HallPoolRuntime = {
    env: "prod",
    config: { game_servers: [first.config, second.config] },
  };
  const result = await requestRoomPool(runtime, account, "allocate", selection);
  assert.equal(result.roomId, room.roomId);
  assert.equal(result.gameServerId, "second");
  assert.equal(result.gameServerDomain, "public.example/second");
  assert.equal(result.hundredDomain, "original-hundred.example");
  carry = { carryUnresolved: true, roomId: room.roomId, roomType: 0 };
  await assert.rejects(requestRoomPool(runtime, account, "allocate", selection), {
    code: 503,
    message: "原牌桌状态不可用，尚有未释放带入",
  });
  carry = { ...room, gameRoomConfigId: 71, gameServerId: "second" };
  await assert.rejects(requestRoomPool(runtime, account, "allocate", selection), {
    code: 503,
    message: "当前仍有其他棋牌桌带入，请先离座",
  });
  assert.equal(first.requests.length, 3);
  assert.equal(second.requests.length, 3);
});

test("real room-pool module replacement preserves an old pending socket and original credentials while new requests use the new module", async (t) => {
  let accept!: () => void, release!: () => void;
  const accepted = new Promise<void>((resolve) => (accept = resolve));
  const server = await node(t, "hot", 0, (request, socket) => {
    if (request.token === "original-token") {
      release = () => {
        send(socket, { ...room, marker: "old" });
        send(socket, { ...room, marker: "duplicate" });
      };
      accept();
    } else send(socket, { ...room, marker: "new" });
  });
  const runtime: HallPoolRuntime = { config: { game_servers: [server.config] } },
    hot = historyFixture([fileURLToPath(new URL("../../hall/src/room-pool.ts", import.meta.url))]);
  try {
    hot.write(0);
    const old: typeof import("../../hall/src/room-pool.ts") = await hot.load(0, 0);
    const pending = old.requestRoomPool(runtime, account, "allocate", selection);
    await accepted;
    hot.write(1);
    const next: typeof import("../../hall/src/room-pool.ts") = await hot.load(0, 1);
    assert.notEqual(next.requestRoomPool, old.requestRoomPool);
    const current = await next.requestRoomPool(
      runtime,
      { userId: 43, token: "new-token" },
      "allocate",
      selection,
    );
    assert.equal(current.marker, "new");
    release();
    assert.equal((await pending).marker, "old");
    assert.deepEqual(
      server.requests.map((request) => request.token),
      ["original-token", "new-token"],
    );
    assert.deepEqual(
      server.requests.map((request) => request.userId),
      [42, 43],
    );
    assert.equal(hot.loader.stats().pendingEntries, 0);
  } finally {
    release?.();
    hot.close();
  }
});
