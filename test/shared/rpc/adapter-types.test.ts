import assert from "node:assert/strict";
import test from "node:test";
import { RpcAdapter, refreshDataAccess } from "../../../shared/rpc/adapters/rpcAdapter.ts";
import { env, loadEnv } from "../../../shared/rpc/env.ts";
import { initRpc, closeRpc, rpcService } from "../../../shared/rpc/index.ts";
import { prodDeps, setProdDeps } from "../../../shared/rpc/implementations/prod/prodDeps.ts";
import { BusRpcProd } from "../../../shared/rpc/implementations/prod/busRpcProd.ts";
import { BusRpcDev } from "../../../cache/rpc/busRpcDev.ts";
import { Redis } from "ioredis";
import { temporaryRedis } from "../../fixtures/temporary-redis.ts";
import { rpcAccessFixture, rpcAccessServices } from "../../fixtures/hot-rpc-access.mts";
import { createLotteryTransport } from "../../../shared/rpc/utils/lotteryGrpc.ts";
import type { LotteryUnaryMethod } from "../../../shared/rpc/types/lottery-transport-types.ts";
import type { ModuleTypeName } from "../../../shared/rpc/types/rpcTypes.ts";

test("both RPC modes select the original service objects and unknown names retain their original rejection", async () => {
  const previous = env.config;
  try {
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
        assert.equal(rpc.bus instanceof (mode === "dev" ? BusRpcDev : BusRpcProd), true);
        assert.throws(() => rpc.getService("unknown" as ModuleTypeName), /Unknown rpc module type/);
        const original = [rpc.gatewayService, rpc.commonService, rpc.lobbyService, rpc.busService];
        await refreshDataAccess({ env: "dev", rpc });
        assert.deepEqual(
          [rpc.gatewayService, rpc.commonService, rpc.lobbyService, rpc.busService],
          original,
        );
      } finally {
        await rpc.bus.close();
      }
    }
  } finally {
    loadEnv(previous);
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
  "real adapter refresh preserves Redis bus subscriptions, sidecar owners and the original pending finance request",
  { timeout: 20000 },
  async (t) => {
    const previous = prodDeps.redis,
      hot = rpcAccessFixture();
    let bus: BusRpcProd | undefined, release!: () => void;
    t.after(async () => {
      release?.();
      hot.close();
      await bus?.close();
      setProdDeps({ redis: previous });
    });
    const redis = await temporaryRedis(t);
    if (!redis) return;
    setProdDeps({ redis });
    bus = new BusRpcProd();
    const rpc = { ...(await rpcAccessServices(hot, 0)), busService: bus },
      original = { ...rpc };
    const owner = { pending: new Map<string, object>() },
      ownerKey = Symbol("isolated-owner");
    Object.defineProperty(rpc.commonService, ownerKey, { value: owner });
    const handlers = bus.handlers,
      sessions = bus.gameSessions,
      carry = bus.cashCarry;
    let notify!: () => void,
      calls = 0;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        notify = resolve;
      });
    const request = { agent: 7, roundId: "original-round", requestId: "original-request" };
    const invoke: LotteryUnaryMethod = function (...args) {
      calls++;
      assert.equal(args[0], request);
      notify();
      const done = args.length === 4 ? args[3] : args[2];
      void gate.then(() => done(null, { code: 0, roundId: "original-round", state: "BETTING" }));
    };
    rpc.commonService.lottery = async () => createLotteryTransport({ Bet: invoke });
    const pending = rpc.commonService.finance("bet", request);
    await started;
    let delivered!: () => void;
    const received: string[] = [],
      message = new Promise<void>((resolve) => {
        delivered = resolve;
      });
    bus.subscribe("isolated:refresh", (value) => {
      received.push(value);
      delivered();
    });
    await bus.sub!.subscribe("isolated:refresh");
    hot.write(1);
    const current: typeof import("../../../shared/rpc/adapters/rpcAdapter.ts") = await hot.load(
      "rpcAdapter.ts",
      1,
    );
    await current.refreshDataAccess({ env: "prod", hotVersion: "typed-refresh", rpc });
    assert.equal(rpc.commonService, original.commonService);
    assert.equal(rpc.gatewayService, original.gatewayService);
    assert.equal(rpc.lobbyService, original.lobbyService);
    assert.equal(rpc.busService, bus);
    assert.equal(rpc.commonService[ownerKey], owner);
    assert.equal(bus.handlers, handlers);
    assert.equal(bus.gameSessions, sessions);
    assert.equal(bus.cashCarry, carry);
    assert.equal(calls, 1);
    await bus.publish("isolated:refresh", "after-refresh");
    await message;
    assert.deepEqual(received, ["after-refresh"]);
    release();
    assert.equal((await pending).roundId, "original-round");
    assert.equal(calls, 1);
  },
);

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
