import type { GameRuntime } from "../../shared/types";
import assert from "node:assert/strict";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { requestRoomPool } from "../../hall/src/room-pool";

async function fixture(t, initial, candidateNodes: number[] = []) {
  const lookups = [];
  const servers = [],
    counts = [0, 0],
    records = [];
  const nodes = [];
  for (let slot = 0; slot < 2; slot++) {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<any>((resolve: (value?: any) => void) => server.once("listening", resolve));
    const address = `127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    nodes.push({
      id: `gs-${slot}`,
      slot,
      address,
      public_ws_url: `ws://127.0.0.1:${11141 + slot}`,
      public_hundred_ws_url: `ws://127.0.0.1:${11141 + slot}/hundred`,
    });
    const rooms = initial[slot] || [];
    server.on("connection", (socket) =>
      socket.on("message", (raw) => {
        const request = JSON.parse(raw.toString());
        lookups.push([slot, request.action]);
        if (request.action === "carry-room") {
          const data = request.includeCandidates && candidateNodes.includes(slot) ? rooms : null;
          socket.send(JSON.stringify({ type: "room-pool-result", code: 200, data }));
          return;
        }
        if (request.action === "list") {
          socket.send(
            JSON.stringify({
              type: "room-pool-result",
              code: 200,
              data: rooms.map((row) => ({ ...row, gameServerId: nodes[slot].id })),
            }),
          );
          return;
        }
        if (request.action === "allocate") {
          counts[slot]++;
          records.push({ slot, selection: request });
          const data = {
            roomId: 700000 + slot,
            roomIndex: slot,
            roomType: 19,
            gameRoomConfigId: 70,
            playMode: 1,
            totalPeople: 0,
            maxPeople: 7,
          };
          if (!rooms.some((row) => row.roomId === data.roomId)) rooms.push(data);
          socket.send(JSON.stringify({ type: "room-pool-result", code: 200, data }));
          return;
        }
        socket.send(
          JSON.stringify({ type: "room-pool-result", code: 400, error: "unexpected action" }),
        );
      }),
    );
    servers.push(server);
  }
  t.after(async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<any>((resolve: (value?: any) => void) => {
            for (const client of server.clients) client.terminate();
            server.close(resolve);
          }),
      ),
    );
  });
  let cursor = 0;
  const runtime: GameRuntime = {
    env: "prod",
    config: { game_servers: nodes },
    rpc: {
      bus: {
        redis: {
          async incr() {
            return ++cursor;
          },
        },
      },
    },
  };
  return { runtime, nodes, counts, records, servers, lookups };
}

const selection = { gameRoomConfigId: 70, roomType: 19, roomIndex: 0 };
const params = { userId: 9001, token: "signed-player-token" };

test("room allocation reuses an available table on its owning instance and returns its public endpoint", async (t) => {
  const state = await fixture(t, [
    [
      {
        roomId: 700000,
        roomIndex: 0,
        roomType: 19,
        gameRoomConfigId: 70,
        totalPeople: 7,
        maxPeople: 7,
      },
    ],
    [
      {
        roomId: 700001,
        roomIndex: 1,
        roomType: 19,
        gameRoomConfigId: 70,
        totalPeople: 1,
        maxPeople: 7,
      },
    ],
  ]);
  const allocation = await requestRoomPool(state.runtime, params, "allocate", selection);
  assert.equal(state.records.length, 1);
  assert.equal(state.records[0].slot, 1);
  assert.equal(state.records[0].selection.roomIndex, 1);
  assert.equal(allocation.gameServerId, "gs-1");
  assert.equal(allocation.gameServerDomain, "127.0.0.1:11142");
});

test("new rooms use Redis-backed round-robin placement and same-request retries stay on one room owner", async (t) => {
  const state = await fixture(t, [[], []]);
  const requests = await Promise.all([
    requestRoomPool(state.runtime, params, "allocate", selection),
    requestRoomPool(state.runtime, { ...params, userId: 9002 }, "allocate", selection),
  ]);
  assert.deepEqual(state.counts, [1, 1]);
  const retry = await requestRoomPool(state.runtime, params, "allocate", {
    ...selection,
    roomIndex: requests.find((row) => row.roomIndex === 0).roomIndex,
  });
  assert.equal(retry.gameServerId, "gs-0");
  assert.equal(state.counts[0], 2);
});

test("explicit reconnect retains full room identity and never allocates a replacement for a missing room", async (t) => {
  const room = {
    roomId: 700001,
    roomIndex: 1,
    roomType: 19,
    gameRoomConfigId: 70,
    totalPeople: 7,
    maxPeople: 7,
  };
  const state = await fixture(t, [[], [room]]);
  const original = await requestRoomPool(state.runtime, params, "allocate", {
    ...selection,
    reconnectRoomId: 700001,
  });
  assert.equal(original.roomId, 700001);
  assert.equal(original.gameServerId, "gs-1");
  assert.equal(state.records.length, 0);
  await assert.rejects(
    requestRoomPool(state.runtime, params, "allocate", { ...selection, reconnectRoomId: 700003 }),
    (error: any) => error.code === 409,
  );
  assert.equal(state.records.length, 0, "missing room must not create a new table");
});

test("an unavailable owner fails closed without trying another instance", async (t) => {
  const state = await fixture(t, [[], []]);
  await new Promise<any>((resolve: (value?: any) => void) => state.servers[1].close(resolve));
  await assert.rejects(
    requestRoomPool(state.runtime, params, "player-profile", {
      roomId: 700001,
      roomType: 19,
      targetUid: 99,
    }),
    (error: any) => error.code === 503,
  );
  assert.deepEqual(state.counts, [0, 0]);
});

test("entry lists only old nodes when the carry check returned candidates", async (t) => {
  const original = { ...selection, roomId: 700001, totalPeople: 7, maxPeople: 7 };
  const s = await fixture(t, [[], [original]], [1]);
  const room = await requestRoomPool(s.runtime, params, "allocate", {
    ...selection, reconnectRoomId: original.roomId,
  });
  assert.equal(room.gameServerId, "gs-1");
  assert.deepEqual(s.lookups.filter(([, op]) => op === "list"), [[0, "list"]]);
  assert.equal(s.records.length, 0);
});
