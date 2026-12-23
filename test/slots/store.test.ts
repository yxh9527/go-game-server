import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { MemoryStore } from "../../cache/slots/memoryStore";
import { ROUND_LOCK_WAIT_MS, type RoundStore } from "../../slots/src/core/store";
import { createRedisStore } from "../../slots/src/session/redisStore";
import { temporaryRedis } from "../fixtures/temporary-redis";

const player = JSON.stringify([48, 1, 10001]);
const other = JSON.stringify([48, 2, 10001]);
const hour = 3_600_000;

function read(store: RoundStore, key: string) {
  return store.locked(key, async (value) => value);
}

function write(store: RoundStore, key: string, value: string | null, dueAt?: number) {
  return store.locked(key, (_, save) => save(value, dueAt));
}

async function exerciseRecovery(first: RoundStore, second: RoundStore) {
  await write(first, other, "2", 30);
  await write(first, player, "1", 0);
  assert.deepEqual(await second.due(0, 5), [player]);
  assert.deepEqual(await second.due(30, 0), []);
  assert.deepEqual(await second.due(30, 1), [player]);
  assert.deepEqual(await first.due(30, 5), [player, other]);
  await second.locked(player, async (value, save) => {
    assert.equal(value, "1");
    await save("3", 30);
    assert.deepEqual(await first.due(30, 5), [player, other]);
    await save("4", 50);
  });
  assert.deepEqual(await first.due(30, 5), [other]);
  assert.deepEqual(await first.due(50, 5), [other, player]);
  await write(second, other, null);
  assert.equal(await read(first, other), null);
  assert.deepEqual(await first.due(50, 5), [player]);
  await write(first, player, "5");
  assert.equal(await read(second, player), "5");
  assert.deepEqual(await second.due(Number.MAX_SAFE_INTEGER, 5), []);
  await write(first, player, null);
}

async function exerciseContention(first: RoundStore, second: RoundStore) {
  await assert.rejects(
    first.locked(player, async (_, save) => {
      await save("0", 10);
      throw new Error("interrupted after checkpoint");
    }),
    /interrupted after checkpoint/,
  );
  const stale = await first.locked(player, async (_, save) => save);
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      (i % 2 ? second : first).locked(player, async (value, save) => {
        assert.notEqual(value, null);
        await setImmediate();
        await save(String(Number(value) + 1), 20);
      }),
    ),
  );
  await assert.rejects(stale(null), /lock lost/);
  assert.equal(await read(first, player), "6");
  assert.deepEqual(await second.due(20, 5), [player]);
}

test("memory rounds serialize updates, keep checkpoints after errors and reschedule recovery", async (t) => {
  const store = new MemoryStore();
  t.after(() => store.close());
  await exerciseRecovery(store, store);
  await exerciseContention(store, store);
});

test("only completed rounds expire after one hour; reads do not renew snapshots", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const store = new MemoryStore();
  t.after(() => store.close());
  await write(store, player, "1");
  await write(store, other, "2");
  await write(store, other, "3", 0);
  t.mock.timers.tick(hour - 1);
  assert.equal(await read(store, player), "1");
  t.mock.timers.tick(1);
  assert.equal(await read(store, player), null);
  assert.equal(await read(store, other), "3");
  assert.deepEqual(await store.due(Date.now(), 5), [other]);
});

test("a timed out waiter cannot take a later turn or block another player", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = new MemoryStore();
  t.after(() => store.close());
  const gate = Promise.withResolvers<void>();
  const owner = store.locked(player, async (_, save) => {
    await gate.promise;
    await save("1", 100);
  });
  const timeout = assert.rejects(write(store, player, "2"), /lock timed out/);
  await write(store, other, "3", 50);
  t.mock.timers.tick(ROUND_LOCK_WAIT_MS);
  await timeout;
  const next = read(store, player);
  gate.resolve();
  await owner;
  assert.equal(await next, "1");
  assert.deepEqual(await store.due(100, 5), [other, player]);
});

test("two Redis instances renew, fence expired owners and share the recovery index", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const config = { redis: { host: [`127.0.0.1:${redis.options.port}`] } };
  const first = await createRedisStore(config, console);
  let second: RoundStore | undefined;
  try {
    second = await createRedisStore(config, console);
    t.mock.timers.enable({ apis: ["setInterval"] });
    await first.locked(player, async () => {
      // 空库中唯一存在的键是此锁，缩短其租约后用虚拟时钟触发续期。
      const [lock] = await redis.keys("*");
      const ttl = await redis.pttl(lock);
      assert.ok(ttl > 0);
      const reduced = Math.floor(ttl / 2);
      await redis.pexpire(lock, reduced);
      t.mock.timers.tick(ttl);
      await first.due(0, 1); // 同一连接上的命令屏障，等续期脚本执行完。
      assert.ok((await redis.pttl(lock)) > reduced);
    });
    t.mock.timers.reset();

    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const old = first.locked(player, async (_, save) => {
      entered.resolve();
      await resume.promise;
      await save("1", 0);
    });
    await Promise.race([entered.promise, old]);
    const [lock] = await redis.keys("*");
    await redis.pexpire(lock, 0);
    await second.locked(player, async (_, save) => {
      await save("2", 50);
      resume.resolve();
      await assert.rejects(old, /lock lost/);
      assert.deepEqual(await first.due(0, 1), []);
      await save("3"); // 旧回调的 finally 不能释放新持有者的锁。
    });
    const [snapshot] = await redis.keys("*");
    const ttl = await redis.pttl(snapshot);
    assert.ok(ttl > hour - 10_000 && ttl <= hour);
    await redis.pexpire(snapshot, 10_000);
    assert.equal(await read(first, player), "3");
    assert.ok((await redis.pttl(snapshot)) <= 10_000);
    await write(first, player, "4", 100);
    assert.equal(await redis.pttl(snapshot), -1);
    await exerciseRecovery(first, second);
    await exerciseContention(first, second);
  } finally {
    await second?.close();
    await first.close();
  }
});
