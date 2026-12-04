import assert from "node:assert/strict";
import test from "node:test";
import {
  acquireGameServerLease,
  gameServerForRoom,
  gameServerSlot,
  normalizeGameServers,
  selectGameServer,
} from "../../shared/game-server-routing.ts";

const nodes = [
  {
    id: "gs-1",
    slot: 0,
    address: "game-server-1:11041",
    public_ws_url: "wss://game.example.com:8445",
    public_hundred_ws_url: "wss://game.example.com:8445/hundred",
  },
  {
    id: "gs-2",
    slot: 1,
    address: "game-server-2:11041",
    public_ws_url: "wss://game.example.com:8446",
    public_hundred_ws_url: "wss://game.example.com:8446/hundred",
  },
];

test("dynamic room index slots and match rendezvous routing remain deterministic", () => {
  for (let index = 0; index < 100; index++) {
    const owner = gameServerForRoom(
      { game_servers: nodes },
      { roomId: 700000 + index, roomType: 19 },
    );
    assert.equal(owner.slot, index % 2);
    assert.equal(
      gameServerForRoom({ game_servers: nodes }, { roomId: 700000 + index, roomType: 19 }).id,
      owner.id,
    );
  }
  for (const roomType of [26, 28, 30, 31]) {
    const room = { roomId: 580000 + roomType, roomType };
    assert.equal(
      gameServerForRoom({ game_servers: nodes }, room).id,
      gameServerForRoom({ game_servers: nodes }, room).id,
    );
  }
  assert.equal(
    gameServerForRoom({ game_servers: nodes }, { roomId: 580058, roomType: 58, agentId: 17 }).id,
    selectGameServer({ game_servers: nodes }, "hundred-agent:17").id,
  );
  assert.throws(
    () => gameServerForRoom({ game_servers: nodes }, { roomId: 580058, roomType: 58 }),
    /代理/,
  );
  assert.throws(
    () =>
      gameServerForRoom(
        { game_servers: nodes, game_server_directory: true },
        { roomId: 580058, roomType: 58, agentId: 17 },
      ),
    /固定归属/,
  );
  const key = "tournament:17:9021";
  assert.equal(
    selectGameServer({ game_servers: nodes }, key).id,
    selectGameServer({ game_servers: nodes }, key).id,
  );
  assert.equal(
    gameServerSlot({
      game_servers: nodes,
      game_server_instance_id: "gs-2",
      game_server_instance_slot: 1,
      game_server_instance_count: 2,
    }).id,
    "gs-2",
  );
  assert.throws(
    () =>
      gameServerSlot({
        game_servers: nodes,
        game_server_instance_id: "gs-2",
        game_server_instance_slot: 0,
        game_server_instance_count: 2,
      }),
    /slot\/count/,
  );
});

test("invalid game-server node identities and slot gaps are rejected", () => {
  assert.throws(
    () =>
      normalizeGameServers({
        game_servers: [
          { id: "x", slot: 0, address: "x:1" },
          { id: "x", slot: 1, address: "y:1" },
        ],
      }),
    /duplicate/,
  );
  assert.throws(
    () =>
      normalizeGameServers({
        game_servers: [
          { id: "x", slot: 0, address: "x:1" },
          { id: "y", slot: 2, address: "y:1" },
        ],
      }),
    /contiguous/,
  );
  assert.throws(
    () =>
      normalizeGameServers({
        game_servers: [{ id: "x", slot: 0, address: "x:1", public_ws_url: "http://bad" }],
      }),
    /Invalid public_ws_url/,
  );
});

test("Redis instance lease excludes duplicate owners, fences lost ownership and rejects topology drift", async () => {
  let now = 1000;
  const values = new Map();
  const redis = {
    async get(key) {
      return values.get(key)?.value || null;
    },
    async set(key, value, ...args) {
      if (args.includes("NX") && values.has(key)) return null;
      values.set(key, { value });
      return "OK";
    },
    async eval(script, _count, key, token) {
      if (values.get(key)?.value !== token) return 0;
      if (script.includes("'DEL'")) values.delete(key);
      return 1;
    },
  };
  const config = {
    game_servers: nodes,
    game_server_instance_id: "gs-1",
    game_server_instance_slot: 0,
    game_server_instance_count: 2,
  };
  const lease = await acquireGameServerLease(config, redis, { clock: () => now, token: "first" });
  await assert.rejects(
    acquireGameServerLease(config, redis, { clock: () => now, token: "second" }),
    /already owned/,
  );
  now += 8000;
  await lease.renew();
  assert.equal(lease.isValid(), true);
  values.set("gogame:game-server-instance:gs-1", { value: "replacement" });
  await assert.rejects(lease.renew(), /ownership lost/);
  assert.equal(lease.isValid(), false);
  await lease.release();
  assert.equal(
    await redis.get("gogame:game-server-instance:gs-1"),
    "replacement",
    "old process cannot delete another owner lease",
  );
  await assert.rejects(
    acquireGameServerLease(
      {
        ...config,
        game_servers: nodes.map((node) => ({
          ...node,
          address: node.address.replace("11041", "11042"),
        })),
      },
      redis,
    ),
    /topology mismatch/,
  );
});
