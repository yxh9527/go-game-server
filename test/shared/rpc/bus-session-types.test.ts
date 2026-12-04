import assert from "node:assert/strict";
import test from "node:test";
import { BusRpcProd } from "../../../shared/rpc/implementations/prod/busRpcProd.ts";
import { prodDeps, setProdDeps } from "../../../shared/rpc/implementations/prod/prodDeps.ts";
import {
  createGameSessionStore,
  createInMemoryGameSessionBackend,
} from "../../../shared/rpc/game-session-store.ts";
import { temporaryRedis } from "../../fixtures/temporary-redis.ts";

test("a production bus without Redis retains cache misses and rejects lease/session ownership operations", async () => {
  const previous = prodDeps.redis;
  setProdDeps({ redis: null });
  const bus = new BusRpcProd();
  try {
    const received: string[] = [];
    bus.subscribe("isolated", (message) => received.push(message));
    await bus.publish("isolated", "no-redis");
    assert.deepEqual(received, []);
    assert.equal(await bus.getCache("missing"), null);
    assert.equal(await bus.setCache("key", "value", 180), false);
    await assert.rejects(bus.cashCarry.get({ agentId: 7, userId: 42 }), {
      code: "CARRY_STORE_UNAVAILABLE",
    });
    await assert.rejects(
      bus.gameSessions.claim({ agentId: 7, userId: 42, loginId: "login", socketId: "socket" }),
      { code: "SESSION_STORE_UNAVAILABLE" },
    );
  } finally {
    await bus.close();
    setProdDeps({ redis: previous });
  }
});

test("real Redis bus routes original subscriptions and cache hits preserve the existing remaining expiry", async (t) => {
  const previous = prodDeps.redis;
  let bus: BusRpcProd | undefined;
  t.after(async () => {
    await bus?.close();
    setProdDeps({ redis: previous });
  });
  const redis = await temporaryRedis(t);
  if (!redis) return;
  setProdDeps({ redis });
  bus = new BusRpcProd();
  const received: string[] = [],
    channel = "isolated:bus-types";
  let notify!: () => void;
  const arrived = new Promise<void>((resolve) => {
    notify = resolve;
  });
  bus.subscribe(channel, (message) => received.push("first:" + message));
  bus.subscribe(channel, (message) => {
    received.push("second:" + message);
    notify();
  });
  bus.subscribe(channel + ":other", () => assert.fail("cross-channel delivery"));
  await bus.sub!.subscribe(channel);
  await bus.publish(channel, '{"original":true}');
  await arrived;
  assert.deepEqual(received, ['first:{"original":true}', 'second:{"original":true}']);
  assert.equal(bus.handlers.get(channel)!.length, 2);
  assert.equal(bus.redis, redis);
  assert.equal(await bus.setCache(42, 100, 180), true);
  assert.equal(await redis.get("42"), "100");
  await redis.pexpire("42", 10000);
  const before = await redis.pttl("42");
  assert.equal(await bus.getCache(42), "100");
  const after = await redis.pttl("42");
  assert.ok(after > 0 && after <= before && after <= 10000, "a cache hit must not renew TTL");
  assert.equal(await bus.setCache("rounded", "v", 2.9), true);
  const rounded = await redis.pttl("rounded");
  assert.ok(rounded > 0 && rounded <= 2000);
  assert.equal(await bus.setCache("minimum", "v", -1), true);
  const minimum = await redis.pttl("minimum");
  assert.ok(minimum > 0 && minimum <= 1000);
  assert.equal(await bus.getCache("absent"), null);
});

test(
  "real Redis carry reads preserve lease expiry and session replacement waits for the original admitted action",
  { timeout: 20000 },
  async (t) => {
    const previous = prodDeps.redis;
    let first: BusRpcProd | undefined, second: BusRpcProd | undefined;
    let release!: () => void;
    t.after(async () => {
      release?.();
      await first?.close();
      await second?.close();
      setProdDeps({ redis: previous });
    });
    const redis = await temporaryRedis(t);
    if (!redis) return;
    setProdDeps({ redis });
    first = new BusRpcProd();
    second = new BusRpcProd();
    const account = { agentId: 7, userId: 42, currency: "CNY" };
    const record = {
      token: "original-lease",
      tableKey: "7:holdem:700000",
      amount: 600,
      revision: 1,
    };
    await first.cashCarry.reserve(account, record);
    const carryKey = "gogame:cash-carry:7:42:CNY";
    await redis.pexpire(carryKey, 10000);
    const remaining = await redis.pttl(carryKey),
      read = await second.cashCarry.get(account);
    assert.equal(read!.token, record.token);
    assert.equal(read!.amount, 600);
    assert.ok(read!.ttlMs! > 0 && read!.ttlMs! <= remaining);
    assert.ok((await redis.pttl(carryKey)) <= remaining);
    await second.cashCarry.update(account, { ...record, amount: 500, revision: 2 });
    assert.equal((await first.cashCarry.get(account))!.amount, 500);
    await assert.rejects(first.cashCarry.renew(account, { token: "foreign" }), /CARRY_EXPIRED/);
    assert.equal(await first.cashCarry.release(account, { token: "foreign" }), null);
    assert.equal((await second.cashCarry.get(account))!.amount, 500);
    const owner = {
      ...account,
      loginId: "original",
      socketId: "main",
      roomId: 700000,
      roomType: 19,
      inRoom: true,
    };
    const claim = await first.gameSessions.claim(owner, {
      identity: "device-a",
      attempt: await first.gameSessions.beginAttempt(42),
    });
    assert.equal(claim.role, "primary");
    assert.equal(await second.gameSessions.verify(owner), 1);
    let notify!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        notify = resolve;
      });
    const action = first.gameSessions.withSession(owner, async () => {
      notify();
      await gate;
      return "original-completed";
    });
    await started;
    const next = { ...owner, loginId: "replacement", socketId: "next" };
    let replaced = false;
    const replacement = second.gameSessions
      .claim(next, { identity: "device-b", attempt: await second.gameSessions.beginAttempt(42) })
      .then((result) => {
        replaced = true;
        return result;
      });
    assert.equal(await first.gameSessions.verify(owner), 1);
    assert.equal(replaced, false);
    release();
    assert.equal(await action, "original-completed");
    assert.equal((await replacement).ok, true);
    assert.equal(await first.gameSessions.verify(owner), 0);
    assert.equal(await second.gameSessions.verify(next), 1);
    assert.equal(await redis.get("gogame:game-session-operation:7:42"), null);
    await second.cashCarry.release(account, { token: "original-lease" });
    assert.equal(await first.cashCarry.get(account), null);
  },
);

test("memory session stores share original records and nested locks, and release queued work after a callback failure", async () => {
  const backend = createInMemoryGameSessionBackend(),
    first = createGameSessionStore({ backend, instanceId: "old" }),
    next = createGameSessionStore({ backend, instanceId: "new" });
  const session = { agentId: 7, userId: 42, loginId: "original", socketId: "socket" };
  try {
    await first.claim(session, { identity: "same" });
    const record = backend.records.get("7:42")!;
    let release!: () => void, notify!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      started = new Promise<void>((resolve) => {
        notify = resolve;
      });
    const error = Error("original callback failed");
    const failed = first.serialize(session, async () => {
      notify();
      await gate;
      throw error;
    });
    const rejected = assert.rejects(failed, (caught) => caught === error);
    await started;
    const queued = next.serialize(session, () => next.serialize(session, () => "nested-completed"));
    assert.equal(backend.records.get("7:42"), record);
    assert.equal(backend.tails.size, 1);
    release();
    await rejected;
    assert.equal(await queued, "nested-completed");
    assert.equal(backend.tails.size, 0);
    assert.equal(await first.verify(session), true);
    assert.equal(await next.verify(session), true);
  } finally {
    await first.close();
    await next.close();
  }
});
