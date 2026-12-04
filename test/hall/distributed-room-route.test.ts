import type { GameRuntime } from "../../shared/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../../hall/src/create-app.ts";
import { createMatchStore } from "../../hall/src/store.ts";
import { createGameServerDirectory } from "../../shared/game-server-routing.ts";
import { temporaryRedis } from "../fixtures/temporary-redis.ts";

test("hall transfer route authenticates the player and resolves current authoritative table ownership", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const snapshot = {
    sequence: 1,
    match: { id: 900, agent_id: 17, state: 2, game_server_instance_id: "distributed" },
    players: [{ match_id: 900, player_id: 99, room_id: 81000003, status: 4 }],
    tables: [
      {
        room_id: 81000003,
        match_id: 900,
        gameServerId: "node-2",
        players: [99],
        domain: "127.0.0.1:18447",
      },
    ],
  };
  const authority = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ code: 0, data: [snapshot] }));
  });
  await new Promise<any>((resolve: (value?: any) => void) =>
    authority.listen(0, "127.0.0.1", resolve),
  );
  t.after(() => new Promise<any>((resolve: (value?: any) => void) => authority.close(resolve)));
  const config = {
    game_server_directory: true,
    game_servers: [{ id: "node-0", slot: 0, address: "127.0.0.1:18445" }],
    match_server: "127.0.0.1:" + (authority.address() as import("node:net").AddressInfo).port,
  };
  await redis.set("gogame:game-server-instance:node-2", "test-owner");
  await createGameServerDirectory(redis as any, config).register(
    { id: "node-2", slot: 2, address: "127.0.0.1:18447", public_ws_url: "ws://127.0.0.1:18447" },
    "test-owner",
    { ready: true },
  );
  await redis.set("gogame:game-server-instance:node-0", "test-auxiliary");
  await createGameServerDirectory(redis as any, config).register(
    {
      id: "node-0",
      slot: 0,
      address: "127.0.0.1:18445",
      public_ws_url: "ws://127.0.0.1:18445",
      public_hundred_ws_url: "ws://127.0.0.1:18445/hundred",
    },
    "test-auxiliary",
    { ready: true },
  );
  await redis.hset("gogame:hundred-agent-owners:v1", "17", "node-0");
  const runtime: GameRuntime = {
    env: "dev",
    hotVersion: "route-authority",
    config,
    matchStore: createMatchStore(),
    roomStore: { list: () => [] },
    bus: { redis },
    gateway: {
      authenticate: async (token, id) => ({ success: token === "valid", userId: id }),
      getLoginData: async (id) => ({ agentId: id === 100 ? 18 : 17 }),
    },
    rpc: { lobby: {}, common: {} },
    log: { error() {} },
  };
  const hall = http.createServer(await createApp(runtime));
  await new Promise<any>((resolve: (value?: any) => void) => hall.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    hall.closeAllConnections();
    return new Promise<any>((resolve: (value?: any) => void) => hall.close(resolve));
  });
  const route = async (body) =>
    await (
      await fetch(
        "http://127.0.0.1:" +
          (hall.address() as import("node:net").AddressInfo).port +
          "/api/internal/v1/game-room-route",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userId: 99,
            token: "valid",
            mttId: 900,
            roomId: 81000003,
            ...body,
          }),
        },
      )
    ).json();
  const accepted = await route({ domain: "attacker:1234" });
  assert.equal(accepted.msgCode, 200);
  assert.equal(accepted.data.domain, "127.0.0.1:18447");
  assert.equal(
    accepted.data.hundredDomain,
    "127.0.0.1:18445/hundred",
    "match transfer keeps the separate agent hundred owner",
  );
  assert.equal((await route({ token: "bad" })).msgCode, 401);
  assert.equal((await route({ roomId: 81000002 })).msgCode, 403);
  assert.equal(
    (await route({ userId: 100, isOb: true })).msgCode,
    403,
    "spectators cannot cross agents",
  );
  assert.equal(
    (await route({ userId: 101 })).msgCode,
    403,
    "non-participant cannot request a player transfer",
  );
  snapshot.sequence++;
  snapshot.match.state = 3;
  assert.equal(
    (await route({})).msgCode,
    200,
    "final merge may reconnect before the final award notification/table cleanup",
  );
  snapshot.sequence++;
  snapshot.match.state = 4;
  assert.equal((await route({})).msgCode, 403, "void matches cannot transfer");
  snapshot.sequence++;
  snapshot.match.state = 2;
  await redis.del("gogame:game-server-instance:node-2");
  assert.equal(
    (await route({})).msgCode,
    503,
    "never choose another healthy node for the same table",
  );
});
