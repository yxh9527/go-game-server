import assert from "node:assert/strict";
import test from "node:test";
import { RpcAdapter } from "../../../shared/rpc/adapters/rpcAdapter";
import { env, loadEnv } from "../../../shared/rpc/env";
import { initRpc, closeRpc, rpcService } from "../../../shared/rpc/index";
import { prodDeps, setProdDeps } from "../../../shared/rpc/implementations/prod/prodDeps";
import { BusRpcProd } from "../../../shared/rpc/implementations/prod/busRpcProd";
import { BusRpcDev } from "../../../cache/rpc/busRpcDev";
import { Redis } from "ioredis";
import { temporaryRedis } from "../../fixtures/temporary-redis";
import type { ModuleTypeName } from "../../../shared/types";

test("both RPC modes select the original service objects and unknown names retain their original rejection", async () => {
  const previous = {
    config: env.config,
    GOGAME_ENV: process.env.GOGAME_ENV,
    IS_DEV: process.env.IS_DEV,
    NODE_ENV: process.env.NODE_ENV,
  };
  try {
    for (const key of ["GOGAME_ENV", "IS_DEV", "NODE_ENV"] as const) delete process.env[key];
    for (const mode of ["dev", "prod"] as const) {
      loadEnv({ env: mode });
      const rpc = new RpcAdapter();
      try {
        for (const name of ["gateway", "common", "lobby", "bus"] as const)
          assert.equal(rpc.getService(name), rpc[name]);
        assert.equal(rpc.gateway, rpc.gatewayService);
        assert.equal(rpc.common, rpc.commonService);
        assert.equal(rpc.lobby, rpc.lobbyService);
        assert.equal(rpc.bus, rpc.busService);
        // Dev classes are loaded via createRequire inside RpcAdapter; name avoids tsx dual copies.
        assert.equal(
          rpc.bus.constructor.name,
          mode === "dev" ? "BusRpcDev" : "BusRpcProd",
        );
        if (mode === "prod") assert.equal(rpc.bus instanceof BusRpcProd, true);
        assert.throws(() => rpc.getService("unknown" as ModuleTypeName), /Unknown rpc module type/);
      } finally {
        await rpc.bus.close();
      }
    }
  } finally {
    for (const key of ["GOGAME_ENV", "IS_DEV", "NODE_ENV"] as const) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    loadEnv(previous.config);
  }
});

test("typed development buses keep fixed cache expiry and share the original memory session owner", async (t) => {
  let at = 1800000000000;
  t.mock.method(Date, "now", () => at);
  const first = new BusRpcDev(),
    second = new BusRpcDev();
  try {
    const cache = first.cache,
      events = first.events,
      received: string[] = [];
    first.subscribe("isolated", (message) => received.push(message));
    await first.publish("isolated", "original");
    assert.deepEqual(received, ["original"]);
    await first.setCache(42, 100, 180);
    const entry = cache.get("42")!;
    at += 179999;
    assert.equal(await first.getCache(42), "100");
    assert.equal(cache.get("42"), entry);
    assert.equal(entry.expiresAt, 1800000180000);
    at++;
    assert.equal(await first.getCache(42), null);
    assert.equal(cache.has("42"), false);
    assert.equal(first.cache, cache);
    assert.equal(first.events, events);
    const owner = {
      agentId: 7,
      userId: 987654,
      loginId: "memory-owner",
      socketId: "memory-socket",
    };
    await first.gameSessions.claim(owner, { identity: "device" });
    assert.equal(first.gameSessions.memoryBackend, second.gameSessions.memoryBackend);
    assert.equal(await second.gameSessions.verify(owner), true);
    await second.gameSessions.release(owner);
    assert.equal(await first.gameSessions.verify(owner), false);
  } finally {
    await first.close();
    await second.close();
  }
});

test(
  "the real RPC initializer and closer keep the exported service and Redis dependency lifecycle in sync",
  { timeout: 20000 },
  async (t) => {
    const previous = env.config,
      previousRedis = prodDeps.redis;
    let initialized = false;
    t.after(async () => {
      if (initialized) await closeRpc();
      loadEnv(previous);
      setProdDeps({ redis: previousRedis });
    });
    const server = await temporaryRedis(t);
    if (!server) return;
    const subscribers: Redis[] = [],
      duplicate = Redis.prototype.duplicate;
    t.mock.method(
      Redis.prototype,
      "duplicate",
      function (this: Redis, ...args: Parameters<Redis["duplicate"]>) {
        const subscriber = duplicate.apply(this, args);
        subscribers.push(subscriber);
        return subscriber;
      },
    );
    const rpc = await initRpc(
      { env: "prod", redis: { host: ["127.0.0.1:" + server.options.port] } },
      { info() {} },
    );
    initialized = true;
    assert.equal(rpcService, rpc);
    assert.equal(prodDeps.redis, rpc.bus.redis);
    assert.equal(await rpc.bus.setCache("isolated-init", "value", 180), true);
    assert.equal(await rpc.bus.getCache("isolated-init"), "value");
    // Session subscription starts asynchronously. Drain its acknowledgement
    // before exercising shutdown so the fixture closes an initialized service.
    await Promise.all(subscribers.map((subscriber) => subscriber.ping()));
    await closeRpc();
    initialized = false;
    assert.equal(rpcService, null);
    assert.equal(prodDeps.redis, null);
  },
);
