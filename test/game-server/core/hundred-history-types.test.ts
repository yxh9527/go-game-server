import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame.ts";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import type {
  HundredHistoryResult,
  HundredHistoryRow,
  HundredHistoryTable,
} from "../../../game-server/src/core/hundred-history-types.ts";

function fixture() {
  return historyFixture(
    [
      "game-server/src/core/hundred-card-history.ts",
      "cache/game-server/hundred-history.ts",
      "game-server/src/games/baccarat/history.ts",
    ].map((name) => fileURLToPath(new URL("../../../" + name, import.meta.url))),
  );
}

test("typed hundred history retains original time, own bets and banker detail across hot replacement without rereading live results", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = fixture(),
    game = new BaccaratGame();
  const table: ReturnType<typeof game.createTable> & { hundredHistory?: HundredHistoryRow[] } =
    game.createTable(700000, 58, { play_mode: 0 });
  table.playerBets.set(42, [{ areaId: 1, total: 100 }]);
  const session = { userId: 42, wallet: 1000 };
  const ctx = fixtureGameContext({ table, session, io: {}, runtime: { env: "dev" } });
  const result: HundredHistoryResult = {
    areas: [1],
    player: [3, 4],
    banker: [0, 1],
    p: 9,
    b: 3,
    settlements: new Map([
      [42, { payout: 200, realScore: 100, areaWinningScores: { 1: 100 }, betOdds: { 1: 1 } }],
    ]),
    bankerSettlements: new Map([
      [
        43,
        {
          score: -100,
          normalTotalBet: 100,
          specialTotalBet: 0,
          areas: [{ bankerType: 1, score: -100, proportion: 100 }],
        },
      ],
    ]),
    bankerTotalWinLoseMap: { 1: -100, 2: 0 },
  };
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-card-history.ts");
    old.record(
      table,
      result,
      new Map<number, unknown>([
        [42, session],
        [43, { userId: 43 }],
      ]),
      { env: "dev" },
    );
    const row = table.hundredHistory![0],
      createdAt = row.createdAt;
    const before = await old.detail(ctx, 1);
    assert.ok(before);
    result.player![0] = 12;
    result.areas.push(2);
    result.settlements!.get(42)!.areaWinningScores[1] = 999;
    result.bankerSettlements!.get(43)!.areas[0].score = -999;
    table.playerBets.get(42)![0].total = 999;
    runtime.write(1);
    const next = (await runtime.load(
      2,
      1,
    )) as typeof import("../../../game-server/src/games/baccarat/history.ts");
    now += 1000;
    next.record(table, result, new Map([[99, {}]]), { env: "dev" });
    assert.equal(table.hundredHistory!.length, 1);
    assert.equal(table.hundredHistory![0], row);
    assert.equal(row.createdAt, createdAt);
    assert.deepEqual(await next.detail(ctx, 1), before);
    const banker = await next.detail({ ...ctx, session: { userId: 43 } }, 1);
    assert.ok(banker);
    assert.equal(banker.bankerInningData!.bankerInningInfoMap[43].dataMap[1].score, -100);
    assert.deepEqual(banker.betDetailTableMap, {});
    assert.equal((await next.detail(ctx, 1))!.bankerInningData, undefined);
    before.betDetailTableMap[1].realScore = 123;
    assert.equal((await next.detail(ctx, 1))!.betDetailTableMap[1].realScore, 100);
    assert.deepEqual((await next.list({ ...ctx, session: { userId: 99 } })).list, []);
    assert.equal(await next.detail({ ...ctx, session: { userId: 99 } }, 1), null);
    for (const inning of [0, -1, 1.5, NaN]) assert.equal(await next.detail(ctx, inning), null);
    const different = game.createTable(700001, 58, { play_mode: 0 });
    assert.equal(await next.detail({ ...ctx, table: different }, 1), null);
    now = createdAt + 8 * 3600000 - 1;
    assert.ok(await next.detail(ctx, 1));
    now++;
    assert.equal(await next.detail(ctx, 1), null);
    assert.equal(table.hundredHistory!.length, 0);
  } finally {
    runtime.close();
  }
});

test("typed development hundred history bounds records and retains numeric fallback odds and reserve factors", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = fixture();
  const table: HundredHistoryTable = {
    roomId: 700000,
    inning: 1,
    playerBets: new Map([[42, [{ areaId: 1, total: 100 }]]]),
    hand: { betReserveFactor: 2, areaOdds: { 1: 0.95 } },
    rules: { betAreaOdds: { 1: 8 } },
  };
  const settlements = new Map([[42, { areaWinningScores: { 1: 95 } }]]),
    viewers = new Map([[42, {}]]);
  try {
    runtime.write(0);
    const old = (await runtime.load(
      1,
      0,
    )) as typeof import("../../../cache/game-server/hundred-history.ts");
    old.record(table, { winAreaIds: [1] }, viewers, settlements);
    const first = old.detail(table, 42, 1)!;
    assert.equal(first.betDetailTableMap[1].score, 295);
    assert.equal(first.betDetailTableMap[1].odds, 0.95);
    table.hand = null;
    table.inning = 2;
    old.record(table, { winAreaIds: [1] }, viewers, settlements);
    assert.equal(old.detail(table, 42, 2)!.betDetailTableMap[1].odds, 8);
    runtime.write(1);
    const next = (await runtime.load(1, 1)) as typeof old;
    for (let inning = 3; inning <= 105; inning++) {
      table.inning = inning;
      now++;
      next.record(table, { winAreaIds: [1] }, viewers, settlements);
    }
    assert.equal(table.hundredHistory!.length, 100);
    assert.equal(table.hundredHistory![0].inning, 6);
    assert.deepEqual(
      next.list(table, 42).list,
      Array.from({ length: 100 }, (_, i) => i + 6),
    );
    assert.equal(next.detail(table, 42, 5), null);
  } finally {
    runtime.close();
  }
});

test("typed shared history does not create room-local records in production calls", async () => {
  const runtime = fixture(),
    game = new BaccaratGame(),
    table = game.createTable(700000, 58, {});
  try {
    runtime.write(0);
    const history = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/hundred-card-history.ts");
    history.record(table, { areas: [1], settlements: new Map() }, new Map(), { env: "prod" });
    assert.equal(Object.hasOwn(table, "hundredHistory"), false);
  } finally {
    runtime.close();
  }
});
