import type { RoomState, GameRuntime } from "../../shared/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { temporaryRedis } from "../fixtures/temporary-redis.ts";
import {
  acquireGameServerLease,
  createGameServerDirectory,
  discoverGameServers,
  logGameServerFault,
} from "../../shared/game-server-routing.ts";

test("real Redis directory discovers scale-out, fences former owners and retains drain requests across renew/restart", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const nodes = Array.from({ length: 3 }, (_, slot) => ({
    id: "node-" + slot,
    slot,
    address: `127.0.0.1:${12000 + slot}`,
    public_ws_url: `ws://127.0.0.1:${12000 + slot}`,
  }));
  const config = {
    game_server_directory: true,
    game_server_primary_id: "node-0",
    game_servers: nodes.slice(0, 2),
  };
  const directory = createGameServerDirectory(redis as any, config),
    leases = [];
  const acquire = async (slot, count = 2) => {
    const lease = await acquireGameServerLease(
      { ...config, game_servers: nodes.slice(0, count), game_server_instance_id: nodes[slot].id },
      redis as any,
    );
    leases.push(lease);
    return lease;
  };
  const first = await acquire(0),
    second = await acquire(1);
  assert.deepEqual(await directory.list(), [], "not advertised before handler is ready");
  await first.renew({ ready: true, tables: 2 });
  await second.renew({ ready: true, tables: 3 });
  assert.equal((await discoverGameServers({ config, bus: { redis } })).length, 2);
  const third = await acquire(2, 3);
  await third.renew({ ready: true });
  assert.equal(
    (await discoverGameServers({ config, bus: { redis } })).length,
    3,
    "old hall seed list discovers new node without restarting",
  );
  await redis.hset("gogame:hundred-agent-owners:v1", "17", "node-0");
  await assert.rejects(directory.drain("node-0", true), (error: any) => error.status === 409);
  await directory.drain("node-1", true);
  await second.renew({ ready: true, tables: 1 });
  assert.equal(second.draining, true);
  assert.deepEqual(
    (await discoverGameServers({ config, bus: { redis } }, { includeDraining: false })).map(
      (row) => row.id,
    ),
    ["node-0", "node-2"],
  );
  assert.ok((await directory.list()).every((row) => !("token" in row)));
  await second.release();
  const replacement = await acquire(1);
  await replacement.renew({ ready: true, tables: 0 });
  assert.equal(replacement.draining, true, "restart cannot silently re-enable a draining member");
  await redis.set("gogame:game-server-instance:node-2", "replacement");
  await assert.rejects(third.renew(), /ownership lost/);
  assert.equal(third.isValid(), false);
  await third.release();
  assert.equal(await redis.get("gogame:game-server-instance:node-2"), "replacement");
  assert.equal((await directory.get("node-2")).online, false);
});

test("ordinary-game exceptions include room/player/finance correlation without state recovery or private payloads", () => {
  const records = [],
    hand = { id: "hand-7", deadline: 123 },
    table: RoomState = {
      agentId: 17,
      roomId: 700128,
      gameId: "holdem",
      roomType: 19,
      phase: "playing",
      hand,
      currentInning: 7,
      members: [
        {
          uid: 99,
          pos: 1,
          point: 800,
          bot: false,
          totalBet: 200,
          hole: [1, 2],
          token: "private-token",
        } as import("../../shared/types.ts").RoomMember & { token: string },
      ],
      observers: [{ uid: 100 }],
      cfg: { password: "private-config" },
      roundFinance: {
        roundId: "round-7",
        revision: 3,
        lastOperation: {
          method: "settle",
          requestId: "request-7",
          state: "failed",
          uncertain: true,
        },
      },
    };
  const runtime: GameRuntime = {
    config: { game_server_instance_id: "node-2", match_control_secret: "private-secret" },
    registry: { tables: new Map<any, any>([[1, table]]), sessions: new Map<any, any>([[1, {}]]) },
    log: { error: (raw) => records.push(JSON.parse(raw)) },
  } as any;
  logGameServerFault(
    runtime,
    Object.assign(new Error("settlement timeout"), { code: "ETIMEDOUT" }),
    {
      table,
      session: {
        agentId: 17,
        userId: 99,
        roomId: table.roomId,
        token: "private-token",
        rawPayload: { password: "private-payload" },
      },
    },
  );
  assert.equal(records.length, 2);
  assert.equal(records[0].recovery, "disabled");
  assert.equal(records[0].fundsReplay, false);
  assert.match(records[0].error.stack, /settlement timeout/);
  assert.equal(records[1].room.finance.lastOperation.requestId, "request-7");
  assert.equal(records[1].room.members[0].point, 800);
  assert.equal(records[1].room.handId, "hand-7");
  assert.ok(!JSON.stringify(records).includes("private-"));
  assert.ok(!JSON.stringify(records).includes("hole"));
  assert.equal(table.hand, hand, "logging never recreates or changes game state");
  const match = { roomId: 81000001, mtt: { id: 900 }, members: [] };
  runtime.registry.tables.set(2 as any, match);
  logGameServerFault(runtime, new Error("ordinary tick failed"), {
    event: "game-tick-failed",
    table,
  });
  assert.equal(
    (match.mtt as any).fault,
    undefined,
    "ordinary faults do not void unrelated competitions",
  );
  logGameServerFault(runtime, Object.assign(new Error("invalid client action"), { status: 400 }), {
    table: match,
  });
  assert.equal((match.mtt as any).fault, undefined);
  logGameServerFault(runtime, new Error("lease lost"), {
    event: "game-server-lease-failed",
    fatal: true,
  });
  assert.equal((match.mtt as any).fault.event, "game-server-lease-failed");
});
