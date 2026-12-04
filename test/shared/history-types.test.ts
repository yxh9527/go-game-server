import assert from "node:assert/strict";
import test from "node:test";
import { queryHistory } from "../../shared/history-query.ts";
import type { HistoryRuntime, NormalizedHistoryQuery } from "../../shared/history-types.ts";

const query = {
  kind: "hands" as const,
  userId: 42,
  agentId: 7,
  currency: "CNY",
  roomType: 24,
  roomId: 700001,
  page: 1,
  size: 10,
  startTime: 1000,
  endTime: 2000,
};

test("cached responses use the requested container and keep unvalidated row fields opaque", async () => {
  const cache = new Map<string, string>(),
    requests: NormalizedHistoryQuery[] = [],
    writes: number[] = [];
  const runtime: HistoryRuntime = {
    bus: {
      async getCache(key: string) {
        return cache.get(key);
      },
      async setCache(key: string, value: string, ttl: number) {
        cache.set(key, value);
        writes.push(ttl);
      },
    },
    gateway: {
      async getUserCenter(input: NormalizedHistoryQuery) {
        requests.push(input);
        return input.kind === "funds"
          ? { logs: [{ source: "one" }], total: 1 }
          : { records: [{ score: "unvalidated" }], total: null };
      },
    },
  };
  const hands = await queryHistory(runtime, query);
  assert.deepEqual(hands.records, [{ score: "unvalidated" }]);
  assert.equal(hands.total, null);
  // An envelope can be valid for one kind while being invalid for another.
  for (const key of cache.keys()) cache.set(key, JSON.stringify({ logs: [], total: 0 }));
  await queryHistory(runtime, query);
  const funds = await queryHistory(runtime, { ...query, kind: "funds" });
  assert.deepEqual(funds.logs, [{ source: "one" }]);
  assert.equal(requests.length, 3);
  assert.deepEqual(writes, [180, 180, 180]);
  await queryHistory(runtime, { ...query, kind: "funds" });
  assert.equal(requests.length, 3);
  assert.equal(writes.length, 3);
});

test("a failed pending query keeps its original owner budget until completion then releases it", async () => {
  let reject!: (error: Error) => void;
  const gate = new Promise<unknown>((_resolve, fail) => {
    reject = fail;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let calls = 0;
  const runtime: HistoryRuntime = {
    gateway: {
      getUserCenter() {
        calls++;
        entered();
        return gate;
      },
    },
  };
  const first = queryHistory(runtime, query),
    second = queryHistory(runtime, query);
  await started;
  const state = runtime.historyQueries!,
    pending = state.pending,
    owners = state.owners!;
  assert.equal(calls, 1);
  assert.equal(pending.size, 1);
  assert.equal(owners.get("7:42:CNY"), 1);
  reject(new Error("source failed"));
  await Promise.all([
    assert.rejects(first, /source failed/),
    assert.rejects(second, /source failed/),
  ]);
  assert.equal(runtime.historyQueries, state);
  assert.equal(state.pending, pending);
  assert.equal(state.owners, owners);
  assert.equal(pending.size, 0);
  assert.equal(owners.size, 0);
});
