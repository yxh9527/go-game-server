import type { GameRuntime } from "../../shared/types.ts";
import WebSocket, { WebSocketServer } from "ws";
import { temporaryRedis } from "./temporary-redis.ts";
import { createHandler } from "../../game-server/src/create-handler.ts";
import { createRegistry, findConfig } from "../../game-server/src/registry.ts";
import { seedRooms } from "../../cache/rpc/seed.ts";
import {
  acquireGameServerLease,
  createGameServerDirectory,
} from "../../shared/game-server-routing.ts";
import {
  createGameSessionStore,
  createInMemoryGameSessionBackend,
} from "../../shared/rpc/game-session-store.ts";
import { createTournamentTables } from "../../match/src/tables.ts";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";

export async function distributedGames(t, { count = 2 }: Record<string, any> = {}) {
  const redis = await temporaryRedis(t);
  if (!redis) return null;
  const servers = [],
    nodes = [],
    games = [],
    errors = [],
    backend = createInMemoryGameSessionBackend(),
    peers = [];
  let at = Date.now();
  const config = {
    game_server_directory: true,
    game_server_legacy_index_count: 2,
    match_control_secret: "isolated-test-secret",
  };
  // Register cleanup first: Redis has an independent lifecycle and hooks run
  // FIFO; close game sockets locally without relying on its availability.
  t.after(async () => {
    for (const peer of peers) peer.socket.terminate();
    for (const game of games) await game.runtime.bus.gameSessions.close();
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<any>((resolve: (value?: any) => void) => {
            for (const peer of server.clients) peer.terminate();
            server.close(resolve);
          }),
      ),
    );
  });
  async function add() {
    const slot = nodes.length,
      server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<any>((resolve: (value?: any) => void) => server.once("listening", resolve));
    servers.push(server);
    const node = {
      id: "node-" + slot,
      slot,
      address: "127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port,
      public_ws_url: "ws://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port,
      public_hundred_ws_url:
        "ws://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port + "/hundred",
    };
    nodes.push(node);
    const localConfig = { ...config, game_servers: [...nodes], game_server_instance_id: node.id };
    const lease = await acquireGameServerLease(localConfig, redis as any);
    const runtime: GameRuntime = {
      env: "dev",
      hotVersion: "distributed-test-" + slot,
      config: localConfig,
      clock: () => at,
      registry: createRegistry(),
      configs: seedRooms(),
      findConfig,
      gateway: {
        validateToken: async (token, uid) => token === "token-" + uid,
        getLoginData: async (uid) => ({ agentId: 17, userName: "user-" + uid }),
      },
      wallet: { load: async (session) => (session.wallet = 10000), persist: async () => {} },
      bus: { redis, gameSessions: createGameSessionStore({ backend, instanceId: node.id }) },
      log: {
        info() {},
        error(...args) {
          errors.push(args);
        },
      },
    };
    let handler = await createHandler(runtime);
    server.on("connection", (socket) => {
      socket.on("message", (raw) =>
        handler.onMessage(socket, raw).catch((error) => errors.push(error)),
      );
      socket.on("close", () => handler.onClose(socket).catch((error) => errors.push(error)));
    });
    await lease.renew({ ready: true });
    const game = {
      runtime,
      lease,
      node,
      tick: () => handler.tick(),
      reload: async () => {
        runtime.hotVersion += "-hot";
        handler = await createHandler(runtime);
      },
    };
    games.push(game);
    return game;
  }
  for (let index = 0; index < count; index++) await add();
  const runtime: GameRuntime = {
    env: "prod",
    hotVersion: "distributed-coordinator",
    config: { ...config, game_servers: [...nodes] },
    bus: { redis },
    clock: () => at,
    store: { listBlinds: async () => [] },
  };
  const coordinator = await createTournamentTables(runtime);
  const directory = createGameServerDirectory(redis as any, config);
  const request = (peer, msgid, payload, expected) =>
    new Promise<any>((resolve: (value?: any) => void, reject) => {
      const timer = setTimeout(() => {
        peer.socket.off("message", listener);
        reject(new Error("missing message " + expected));
      }, 3000);
      function listener(raw) {
        const frame = decodeFrame(raw);
        if (frame?.msgid !== expected) return;
        clearTimeout(timer);
        peer.socket.off("message", listener);
        resolve(frame.payload);
      }
      peer.socket.on("message", listener);
      peer.socket.send(encodeFrame(msgid, payload));
    });
  async function join(slot, uid, roomId) {
    const socket = new WebSocket("ws://" + nodes[slot].address),
      peer = { socket, uid, messages: [] };
    peers.push(peer);
    socket.on("message", (raw) => {
      try {
        peer.messages.push(decodeFrame(raw));
      } catch {}
    });
    await new Promise<any>((resolve: (value?: any) => void, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const login = await request(
      peer,
      SEND.ROOM_LOGIN,
      { userId: uid, userToken: "token-" + uid, roomId },
      PUSH.ROOM_LOGIN,
    );
    if (login.opType !== 0) throw new Error("login failed: " + JSON.stringify(login));
    await request(
      peer,
      SEND.SEND_JOIN_ROOM,
      { roomId, roomType: 101, isOb: true },
      PUSH.ROOM_TYPE_RESULT,
    );
    return peer;
  }
  const tables = () => games.flatMap((game) => [...game.runtime.registry.tables.values()]);
  function settle() {
    for (const table of tables()) {
      table.hand = null;
      table.phase = "idle";
      table.startAt = 0;
      table.mtt.paused = true;
    }
  }
  return {
    redis,
    config,
    runtime,
    coordinator,
    directory,
    nodes,
    games,
    errors,
    add,
    join,
    request,
    tables,
    settle,
    now: () => at,
    advanceTime: (ms) => (at += ms),
    row: {
      id: 900,
      agent_id: 17,
      init_point: 100,
      small_blind: 5,
      big_blind: 10,
      start_time: at,
      delay_register_time: 300,
    },
    players: (n) =>
      Array.from({ length: n }, (_, index) => ({
        userId: 10001 + index,
        name: "user-" + index,
        points: 100,
      })),
  };
}
