import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import type { GameContext } from "../../../../game-server/src/core/game-types.ts";
import type {
  ScratchHistoryContext,
  ScratchHistoryQuery,
} from "../../../../game-server/src/games/ggl-core/history-types.ts";
import type { ScratchEngineRuntime } from "../../../../game-server/src/games/ggl-core/engine-types.ts";
import type {
  ScratchRpcContext,
  ScratchRpcResident,
} from "../../../../game-server/src/games/ggl-core/rpc-ticket-types.ts";
import { list } from "../../../../game-server/src/games/ggl-core/history.ts";
import { createScratchTable } from "../../../../game-server/src/games/ggl-core/engine.ts";
import config from "../../../../game-server/src/games/ggl-mjhl/config.ts";

test("actual scratch history entry requires its minimal trusted table and typed ES/cache provider", () => {
  const verify = (
    legacy: GameContext,
    ctx: ScratchHistoryContext,
    runtime: ScratchEngineRuntime,
    query: ScratchHistoryQuery,
  ) => {
    list(ctx);
    const historyRuntime: ScratchHistoryContext["runtime"] = runtime;
    void historyRuntime;
    // @ts-expect-error A dispatcher context does not prove scratch identity/configuration fields.
    list(legacy);
    // @ts-expect-error Supported denominations remain numeric in the actual history table.
    ctx.table.config = { denominations: ["100"], winMultipliers: [0] };
    // @ts-expect-error The declared player identity cannot be a raw client string.
    ctx.session.userId = "42";
    // @ts-expect-error The ES gateway receives the canonical numeric room ID.
    query.roomId = "61010026";
    // @ts-expect-error Cache lifetime uses seconds as a number.
    runtime.rpc!.bus!.setCache("key", "value", "180");
    // @ts-expect-error Pending reads retain complete native history results.
    ctx.runtime.scratchHistoryReads!.pending.set("key", Promise.resolve({ winInfo: [] }));
  };
  void verify;
});

test("engine and RPC history entries retain one ES read and the original runtime/queue across replacement", async () => {
  const hot = historyFixture(
    ["history", "engine", "rpc-tickets"].map((name) =>
      fileURLToPath(
        new URL("../../../../game-server/src/games/ggl-core/" + name + ".ts", import.meta.url),
      ),
    ),
  );
  const table = createScratchTable(61010026, 61, { game_type: 1004, finance_level: 1 }, config);
  table.agentId = 7;
  const queries: ScratchHistoryQuery[] = [],
    cache = new Map<string, string>(),
    writes: { key: string; ttl: number }[] = [];
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    began = new Promise<void>((resolve) => {
      started = resolve;
    });
  const ctx: ScratchRpcContext = {
    table,
    session: { agentId: 7, userId: 42, currency: "CNY" },
    financialGameId: 91061,
    runtime: {
      env: "prod",
      wallet: {
        guardExternalMoney() {
          assert.fail("history must not guard money");
        },
        async load() {
          assert.fail("history must not load money");
        },
      },
      rpc: {
        bus: {
          async getCache(key) {
            return cache.get(key);
          },
          async setCache(key, value, ttl) {
            writes.push({ key, ttl });
            cache.set(key, value);
          },
        },
        gateway: {
          async getScratchHistory(query) {
            queries.push(query);
            started();
            await gate;
            return {
              records: [
                {
                  agentId: 7,
                  userId: 42,
                  currency: "CNY",
                  gameId: 91061,
                  log: {
                    roomType: 61,
                    roomId: table.roomId,
                    gameRoomId: table.gameRoomId,
                    serialNo: "original",
                    faceValue: 100,
                    huMask: Array<number>(20).fill(2),
                    huCount: 0,
                    multiplier: 0,
                    amount: -100,
                  },
                },
              ],
            };
          },
        },
      },
    },
  };
  const common = {
    async scratch() {
      assert.fail("history must not invoke the financial ticket RPC");
    },
  };
  const routes = {
    resolve: () => ({
      gameType: 1004,
      roomType: 61,
      number: 91061,
      symbol: "test",
      state: 1,
      isFrozen: 0,
    }),
  };
  const ownerKey = Symbol.for("gogame.scratch.rpc.tasks.v1");
  try {
    hot.write(0);
    const oldEngine = (await hot.load(
      1,
      0,
    )) as typeof import("../../../../game-server/src/games/ggl-core/engine.ts");
    const oldRpc = (await hot.load(
      2,
      0,
    )) as typeof import("../../../../game-server/src/games/ggl-core/rpc-tickets.ts");
    const original = oldEngine.scratchHistory(ctx);
    await began;
    const state = ctx.runtime.scratchHistoryReads!,
      pending = state.pending,
      task = [...pending.values()][0];
    const firstAdapter = oldRpc.createRpcScratchTickets(common, { routes }),
      firstRpc = firstAdapter.history(ctx);
    const owner = (common as ScratchRpcResident)[ownerKey]!,
      tasks = owner.tasks,
      counts = owner.pendingCounts;
    hot.write(1);
    const nextEngine = (await hot.load(1, 1)) as typeof oldEngine,
      nextRpc = (await hot.load(2, 1)) as typeof oldRpc;
    const follower = nextEngine.scratchHistory(ctx),
      secondRpc = nextRpc.createRpcScratchTickets(common, { routes }).history(ctx);
    assert.equal(ctx.runtime.scratchHistoryReads, state);
    assert.equal(state.pending, pending);
    assert.equal([...pending.values()][0], task);
    assert.equal(owner.pendingTotal, 2);
    assert.equal(owner.tasks, tasks);
    assert.equal(owner.pendingCounts, counts);
    assert.equal(queries.length, 1);
    release();
    const [first, second, third, fourth] = await Promise.all([
      original,
      firstRpc,
      follower,
      secondRpc,
    ]);
    assert.equal(first.winInfo, third.winInfo);
    assert.deepEqual(second, first.winInfo);
    assert.deepEqual(fourth, first.winInfo);
    assert.deepEqual(
      first.winInfo.map((row) => {
        assert.ok(row && typeof row === "object" && "serialNo" in row);
        return row.serialNo;
      }),
      ["original"],
    );
    assert.equal(queries.length, 1);
    assert.equal(queries[0].gameId, 91061);
    assert.equal(queries[0].agentId, 7);
    assert.equal(queries[0].userId, 42);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].ttl, 180);
    assert.equal(pending.size, 0);
    assert.equal((common as ScratchRpcResident)[ownerKey], owner);
    assert.equal(tasks.size, 0);
    assert.equal(counts.size, 0);
    assert.equal(owner.pendingTotal, 0);
  } finally {
    release();
    hot.close();
  }
});
