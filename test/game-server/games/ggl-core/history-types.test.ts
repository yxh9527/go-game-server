import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import { GglMjhlGame } from "../../../../game-server/src/games/ggl-mjhl/GglMjhlGame.ts";
import { GglQueenGame } from "../../../../game-server/src/games/ggl-queen/GglQueenGame.ts";
import type {
  ScratchHistoryReads,
  ScratchHistoryQuery,
  ScratchHistoryStoredRow,
} from "../../../../game-server/src/games/ggl-core/history-types.ts";

function fixture() {
  return historyFixture([
    fileURLToPath(
      new URL("../../../../game-server/src/games/ggl-core/history.ts", import.meta.url),
    ),
  ]);
}

for (const Game of [GglMjhlGame, GglQueenGame])
  test(
    "typed " +
      Game.name +
      " history shares the original pending ES query across replacement and never renews a cache hit",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const hot = fixture(),
        game = new Game(),
        table = game.createTable(700000, game.roomTypes[0], {});
      table.agentId = 7;
      const session = { agentId: 7, userId: 42, currency: "CNY" };
      const cache = new Map<string, { value: string; expires: number }>(),
        writes: { key: string; ttl: number }[] = [],
        queries: ScratchHistoryQuery[] = [];
      let release!: () => void, started!: () => void;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const log = {
        roomId: table.roomId,
        roomType: table.roomType,
        gameRoomId: table.gameRoomId,
        serialNo: "original",
        faceValue: 100,
        huMask: Array<number>(20).fill(2),
        huCount: 0,
        multiplier: 0,
        amount: -100,
      };
      const row: ScratchHistoryStoredRow = {
        agentId: 7,
        userId: 42,
        currency: "CNY",
        gameId: 91000 + table.roomType,
        log: JSON.stringify(log),
      };
      const runtime: {
        scratchHistoryReads?: ScratchHistoryReads;
        rpc: {
          bus: {
            getCache(key: string): Promise<unknown>;
            setCache(key: string, value: string, ttl: number): Promise<unknown>;
          };
          gateway: {
            getScratchHistory(
              query: ScratchHistoryQuery,
            ): Promise<{ records: ScratchHistoryStoredRow[] }>;
          };
        };
      } = {
        rpc: {
          bus: {
            async getCache(key) {
              const item = cache.get(key);
              return item && now < item.expires ? item.value : null;
            },
            async setCache(key, value, ttl) {
              writes.push({ key, ttl });
              cache.set(key, { value, expires: now + ttl * 1000 });
            },
          },
          gateway: {
            async getScratchHistory(query) {
              queries.push(query);
              if (queries.length === 1) {
                started();
                await gate;
              }
              return {
                records: [
                  { ...row, log: JSON.stringify({ ...log, serialNo: "newer" }) },
                  row,
                  row,
                  { ...row, userId: 99 },
                  { ...row, log: JSON.stringify({ ...log, serialNo: "bad-amount", amount: 100 }) },
                ],
              };
            },
          },
        },
      };
      const ctx = { table, session, runtime, financialGameId: 91000 + table.roomType };
      try {
        hot.write(0);
        const old = (await hot.load(
          0,
          0,
        )) as typeof import("../../../../game-server/src/games/ggl-core/history.ts");
        const pending = old.list(ctx);
        await began;
        const state = runtime.scratchHistoryReads!,
          map = state.pending,
          key = [...map.keys()][0],
          task = map.get(key);
        assert.equal(map.size, 1);
        hot.write(1);
        const next = (await hot.load(0, 1)) as typeof old;
        const followers = Array.from({ length: 10 }, () => next.list(ctx));
        assert.equal(runtime.scratchHistoryReads, state);
        assert.equal(state.pending, map);
        assert.equal(map.get(key), task);
        assert.equal(queries.length, 1);
        assert.equal(writes.length, 0);
        release();
        const results = await Promise.all([pending, ...followers]);
        assert.ok(results.every((result) => result === results[0]));
        assert.deepEqual(
          results[0].winInfo.map((win) => win.serialNo),
          ["original", "newer"],
        );
        assert.equal(map.size, 0);
        assert.equal(writes.length, 1);
        assert.equal(writes[0].ttl, 180);
        assert.equal(queries[0].endTime - queries[0].startTime, 31 * 86400000);
        const expires = cache.get(key)!.expires;
        now = expires - 1;
        assert.deepEqual(await next.list(ctx), results[0]);
        assert.equal(cache.get(key)!.expires, expires);
        assert.equal(writes.length, 1);
        assert.equal(queries.length, 1);
        now = expires;
        await old.list(ctx);
        assert.equal(queries.length, 2);
        assert.equal(writes.length, 2);
        assert.equal(writes[1].key, key);
        assert.equal(map.size, 0);
        const foreign = await next.list({ ...ctx, session: { ...session, userId: 100 } });
        assert.deepEqual(foreign.winInfo, []);
        assert.notEqual(writes.at(-1)!.key, key);
        assert.equal(queries.at(-1)!.userId, 100);
      } finally {
        release();
        hot.close();
      }
    },
  );

test("typed scratch history clears a failed original query after replacement and later requests can retry ES", async () => {
  const hot = fixture(),
    table = new GglMjhlGame().createTable(700000, 61, {});
  table.agentId = 7;
  let reject!: (error: Error) => void, started!: () => void;
  const gate = new Promise<{ records: unknown[] }>((_resolve, rejectQuery) => {
    reject = rejectQuery;
  });
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  let reads = 0,
    writes = 0;
  const runtime: {
    scratchHistoryReads?: ScratchHistoryReads;
    gateway: { getScratchHistory(): Promise<{ records: unknown[] }> };
    rpc: { bus: { getCache(): Promise<null>; setCache(): Promise<void> } };
  } = {
    gateway: {
      async getScratchHistory() {
        reads++;
        if (reads === 1) {
          started();
          return gate;
        }
        return { records: [] };
      },
    },
    rpc: {
      bus: {
        async getCache() {
          return null;
        },
        async setCache() {
          writes++;
        },
      },
    },
  };
  const ctx = { table, session: { agentId: 7, userId: 42, currency: "CNY" }, runtime };
  try {
    hot.write(0);
    const old = (await hot.load(
      0,
      0,
    )) as typeof import("../../../../game-server/src/games/ggl-core/history.ts");
    const pending = old.list(ctx);
    await began;
    const state = runtime.scratchHistoryReads!,
      map = state.pending;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old;
    const follower = next.list(ctx),
      failures = Promise.all([
        assert.rejects(pending, /ES offline/),
        assert.rejects(follower, /ES offline/),
      ]);
    reject(Error("ES offline"));
    await failures;
    assert.equal(map.size, 0);
    assert.equal(reads, 1);
    assert.equal(writes, 0);
    assert.deepEqual(await next.list(ctx), { gameRoomId: table.gameRoomId, winInfo: [] });
    assert.equal(runtime.scratchHistoryReads, state);
    assert.equal(reads, 2);
    assert.equal(writes, 1);
    assert.equal(map.size, 0);
  } finally {
    hot.close();
  }
});
