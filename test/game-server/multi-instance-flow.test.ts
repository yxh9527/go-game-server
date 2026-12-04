import type { RoomConfig, GameRuntime } from "../../shared/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import http from "node:http";
import { createApp } from "../../hall/src/create-app.ts";
import { createHandler } from "../../game-server/src/create-handler.ts";
import { createRegistry, findConfig } from "../../game-server/src/registry.ts";
import {
  createGameSessionStore,
  createInMemoryGameSessionBackend,
} from "../../shared/rpc/game-session-store.ts";
import { requestRoomPool } from "../../hall/src/room-pool.ts";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";
import { seedRooms } from "../../cache/rpc/seed.ts";

test("two real handlers keep same-table players and reconnects together and reject wrong-shard login before session takeover", async (t) => {
  const errors = [],
    servers = [],
    nodes = [],
    runtimes = [],
    handlers = [],
    clients = [];
  const records = new Map(),
    backend = createInMemoryGameSessionBackend();
  const redis = {
    async incr(key) {
      return this.incrby(key, 1);
    },
    async incrby(key, step) {
      const value = (records.get(key) || 0) + step;
      records.set(key, value);
      return value;
    },
  };
  for (let slot = 0; slot < 2; slot++) {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<any>((resolve: (value?: any) => void) => server.once("listening", resolve));
    servers.push(server);
    nodes.push({
      id: `node-${slot}`,
      slot,
      address: `127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`,
      public_ws_url: `ws://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`,
      public_hundred_ws_url: `ws://127.0.0.1:${servers[0].address().port}/hundred`,
    });
  }
  t.after(async () => {
    for (const client of clients) client.terminate();
    for (const runtime of runtimes) await runtime.bus.gameSessions.close();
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
  const cfg: RoomConfig = {
    game_room_config_id: 70,
    room_type: 19,
    game_type: 19,
    play_mode: 0,
    room_index: 0,
    small_blind: 10,
    big_blind: 20,
    carry_min: 500,
    state: 1,
  };
  for (let slot = 0; slot < 2; slot++) {
    const runtime: GameRuntime = {
      env: "dev",
      hotVersion: `real-shard-${slot}`,
      registry: createRegistry(),
      configs: [cfg, ...seedRooms().filter((row) => row.room_type !== 19)],
      findConfig,
      config: {
        game_servers: nodes,
        game_server_instance_id: nodes[slot].id,
        game_server_instance_slot: slot,
        game_server_instance_count: 2,
      },
      gateway: {
        validateToken: async (token, uid) => token === `token-${uid}`,
        getLoginData: async () => ({ agentId: 17 }),
      },
      wallet: {
        async load(session) {
          session.wallet = 10000;
        },
        async persist() {},
      },
      bus: { redis, gameSessions: createGameSessionStore({ backend, instanceId: nodes[slot].id }) },
      log: {
        info() {},
        error(...args) {
          errors.push(args);
        },
      },
    };
    const handler = await createHandler(runtime);
    handlers.push(handler);
    runtimes.push(runtime);
    servers[slot].on("connection", (socket) => {
      socket.on("message", (data) =>
        handler.onMessage(socket, data).catch((error) => errors.push(error.message)),
      );
      socket.on("close", () =>
        handler.onClose(socket).catch((error) => errors.push(error.message)),
      );
    });
  }
  const hall = { env: "prod", config: { game_servers: nodes }, rpc: { bus: { redis } } };
  const choose = (uid) =>
    requestRoomPool(hall as any, { userId: uid, token: `token-${uid}` }, "allocate", {
      gameRoomConfigId: 70,
      roomType: 19,
    });
  const first = await choose(101);
  assert.equal(first.gameServerId, "node-0");
  const roomA = runtimes[0].registry.getTable(first.roomId, 17, "holdem");
  roomA.members = Array.from({ length: 7 }, (_, pos) => ({
    uid: 900 + pos,
    pos,
    point: 1000,
    bot: true,
  }));
  const second = await choose(102);
  assert.equal(second.gameServerId, "node-1");
  assert.notEqual(first.roomId, second.roomId);
  const roomB = runtimes[1].registry.getTable(second.roomId, 17, "holdem");
  assert.ok(roomB);
  assert.equal(runtimes[0].registry.getTable(second.roomId, 17, "holdem"), null);

  async function connect(slot) {
    const socket = new WebSocket("ws://" + nodes[slot].address);
    clients.push(socket);
    await new Promise<any>((resolve: (value?: any) => void, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return socket;
  }
  function request(socket, msgid, payload, expected) {
    return new Promise<any>((resolve: (value?: any) => void, reject) => {
      const timer = setTimeout(() => {
        socket.off("message", listener);
        reject(new Error("missing message " + expected + " " + JSON.stringify(errors)));
      }, 3000);
      function listener(raw) {
        const frame = decodeFrame(raw);
        if (frame?.msgid !== expected) return;
        clearTimeout(timer);
        socket.off("message", listener);
        resolve(frame.payload);
      }
      socket.on("message", listener);
      socket.send(encodeFrame(msgid, payload));
    });
  }
  const login = async (socket, uid) =>
    request(
      socket,
      SEND.ROOM_LOGIN,
      { userId: uid, userToken: `token-${uid}`, roomId: second.roomId },
      PUSH.ROOM_LOGIN,
    );
  const player = await connect(1);
  assert.equal((await login(player, 102)).opType, 0);
  await request(
    player,
    SEND.SEND_JOIN_ROOM,
    { roomId: second.roomId, roomType: 19 },
    PUSH.GAME_POINT_UPDATE,
  );
  const another = await choose(103);
  assert.equal(another.roomId, second.roomId);
  const hallRuntime = {
    env: "dev",
    hotVersion: "real-shard-hall",
    config: hall.config,
    roomStore: { list: () => [cfg] },
    matchStore: { listMatches: () => [] },
    rpc: { bus: { redis }, lobby: {}, common: {} },
    log: {
      error(...args) {
        errors.push(args);
      },
    },
  };
  const hallServer = http.createServer(await createApp(hallRuntime as any));
  await new Promise<any>((resolve: (value?: any) => void) =>
    hallServer.listen(0, "127.0.0.1", resolve),
  );
  t.after(async () => {
    hallServer.closeAllConnections();
    await new Promise<any>((resolve: (value?: any) => void) => hallServer.close(resolve));
  });
  const query = new URLSearchParams({
    op: "45",
    userId: "104",
    token: "token-104",
    param: Buffer.from(
      new URLSearchParams({ gameType: "19", roomType: "19", gameRoomConfigId: "70" }).toString(),
    ).toString("base64"),
  });
  const payload = await (
    await fetch(
      `http://127.0.0.1:${(hallServer.address() as import("node:net").AddressInfo).port}/api/internal/v1/do?${query}`,
    )
  ).json();
  assert.equal(payload.msgCode, 200, JSON.stringify(payload));
  assert.equal(payload.data.roomId, second.roomId);
  assert.equal(
    payload.data.domain,
    nodes[1].address,
    "hall returns owning public host without ws prefix",
  );
  assert.equal(
    payload.data.hundredDomain,
    nodes[0].address + "/hundred",
    "auxiliary is directed to the primary hundred shard",
  );
  const peer = await connect(1);
  assert.equal((await login(peer, 103)).opType, 0);
  await request(
    peer,
    SEND.SEND_JOIN_ROOM,
    { roomId: second.roomId, roomType: 19 },
    PUSH.GAME_POINT_UPDATE,
  );
  assert.deepEqual(
    roomB.observers
      .filter((member) => [102, 103].includes(member.uid))
      .map((member) => member.uid)
      .sort(),
    [102, 103],
  );
  const auxiliary = await connect(0);
  const paired = await request(
    auxiliary,
    SEND.ROOM_LOGIN,
    { userId: 102, userToken: "token-102", roomId: second.roomId, auxiliaryOnly: true },
    PUSH.ROOM_LOGIN,
  );
  assert.equal(
    paired.opType,
    0,
    "hundred auxiliary can pair with a main socket hosted by another shard",
  );
  assert.equal(
    [...runtimes[0].registry.sessions.values()].find((session) => session.userId === 102)
      ?.loginRole,
    "hundred",
  );
  assert.equal(
    runtimes[0].registry.getTable(second.roomId, 17, "holdem"),
    null,
    "auxiliary must not duplicate the main table",
  );
  const wrong = await connect(0);
  assert.equal((await login(wrong, 102)).opType, -1);
  const session = [...runtimes[1].registry.sessions.values()].find(
    (session) => session.userId === 102,
  );
  assert.equal(
    await runtimes[1].bus.gameSessions.verify(session),
    true,
    "wrong-shard login must not replace a valid session",
  );
  const reconnected = await connect(1);
  assert.equal((await login(reconnected, 102)).opType, 0);
  await request(
    reconnected,
    SEND.SEND_JOIN_ROOM,
    { roomId: second.roomId, roomType: 19 },
    PUSH.GAME_POINT_UPDATE,
  );
  assert.equal(
    runtimes[1].registry.getTable(second.roomId, 17, "holdem"),
    roomB,
    "reconnect retains original table object",
  );
  assert.equal(roomB.observers.filter((member) => member.uid === 102).length, 1);
  for (const roomType of [24, 25, 26, 27, 28, 30, 31, 32]) {
    const row = runtimes[0].configs.find((row) => row.room_type === roomType);
    assert.ok(row, "missing test room type " + roomType);
    const result = await requestRoomPool(
      hall as any,
      { userId: 200 + roomType, token: `token-${200 + roomType}` },
      "allocate",
      {
        gameRoomConfigId: row.game_room_config_id,
        roomType,
      },
    );
    const slot = (result.roomId % 10000) % 2;
    assert.ok(runtimes[slot].registry.getTable(result.roomId, 17));
    assert.equal(runtimes[1 - slot].registry.getTable(result.roomId, 17), null);
  }
  assert.ok(
    errors.every((row) => String(row).includes("Room is not active on this game-server")),
    JSON.stringify(errors),
  );
});
