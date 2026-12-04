import type { GameRuntime } from "../../shared/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../../match/src/create-app.ts";
import { createMemoryStore } from "../../cache/rpc/store.ts";
import { temporaryRedis } from "../fixtures/temporary-redis.ts";
import { createGameServerDirectory } from "../../shared/game-server-routing.ts";

test("only platform administrators may list/drain game-server instances and assigned hundred owners are protected", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const runtime: GameRuntime = {
    env: "dev",
    hotVersion: "instance-admin",
    config: {
      tournament_scheduler: false,
      admin_token: "platform",
      admin_agents: [{ agent_id: 17, token: "agent" }],
      game_server_primary_id: "primary",
    },
    store: createMemoryStore(),
    log: { error() {} },
    bus: { redis, publish: async () => {} },
  };
  const directory = createGameServerDirectory(redis as any, runtime.config);
  for (const id of ["primary", "secondary"]) {
    await redis.set("gogame:game-server-instance:" + id, "private-owner-" + id);
    await directory.register({ id, address: "127.0.0.1:1234" } as any, "private-owner-" + id, {
      ready: true,
      tables: 0,
      matches: 0,
    });
  }
  await redis.hset("gogame:hundred-agent-owners:v1", "17", "primary");
  const server = http.createServer(await createApp(runtime));
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  t.after(() => {
    server.closeAllConnections();
    return new Promise<any>((resolve: (value?: any) => void) => server.close(resolve));
  });
  const request = async (path, token = "platform", body?: any) => {
    const response = await fetch(
      "http://127.0.0.1:" +
        (server.address() as import("node:net").AddressInfo).port +
        "/internal/v1/management/game-servers" +
        path,
      {
        method: body ? "POST" : "GET",
        headers: { "X-Admin-Token": token, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      },
    );
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await request("", "agent")).status, 403);
  assert.equal((await request("", "bad")).status, 403);
  const list = await request("");
  assert.equal(list.body.data.length, 2);
  assert.ok(!JSON.stringify(list).includes("private-owner"));
  assert.equal((await request("/primary/drain", "platform", { draining: true })).status, 409);
  assert.equal((await request("/secondary/drain", "platform", { draining: "true" })).status, 400);
  assert.equal((await request("/secondary/drain", "agent", { draining: true })).status, 403);
  assert.equal(
    (await request("/secondary/drain", "platform", { draining: true })).body.data.draining,
    true,
  );
  assert.equal(
    (await request("/secondary/drain", "platform", { draining: false })).body.data.draining,
    false,
  );
});
