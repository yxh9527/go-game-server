import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import type { TableIO } from "../../../../game-server/src/core/game-types.ts";
import type { BairenSession } from "../../../../game-server/src/core/bairen-entry-types.ts";
import type { BairenEngineIO } from "../../../../game-server/src/core/bairen-engine-types.ts";
import { visibleCards } from "../../../../game-server/src/games/hundred-holdem/hand.ts";

for (const [mode, visible] of [
  [1, 0],
  [2, 3],
  [3, 2],
  [4, 1],
  [5, 0],
])
  test(
    "typed hundred holdem mode " +
      mode +
      " keeps original disclosure, rankings and settlement through wrapper replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.42);
      const runtime = historyFixture(
        [
          "core/HundredGame",
          "core/BairenGame",
          "core/bairen-engine",
          "games/hundred-holdem/config",
          "games/hundred-holdem/hand",
          "games/hundred-holdem/engine",
          "games/hundred-holdem/HundredHoldemGame",
          "games/hundred-holdem/index",
        ].map((name) =>
          fileURLToPath(new URL("../../../../game-server/src/" + name + ".ts", import.meta.url)),
        ),
      );
      const session: BairenSession = { userId: 42, wallet: 10000 };
      let release!: () => void,
        started!: () => void,
        credits = 0;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const io: TableIO & BairenEngineIO = {
        wallet: {
          debit(player: BairenSession, amount: number) {
            player.wallet! -= amount;
            return { ok: true };
          },
          async credit(player: BairenSession, amount: number) {
            credits++;
            started();
            await gate;
            player.wallet! += amount;
            return { ok: true };
          },
          async persist() {},
        },
        broadcast() {},
        send() {},
        sendUser() {},
        forEachPlayer(visit) {
          visit(session);
        },
      };
      try {
        runtime.write(0);
        const { default: game } = (await runtime.load(
          7,
          0,
        )) as typeof import("../../../../game-server/src/games/hundred-holdem/index.ts");
        const { BairenGame } = (await runtime.load(
          1,
          0,
        )) as typeof import("../../../../game-server/src/core/BairenGame.ts");
        assert.equal(game.createTable, BairenGame.prototype.createTable);
        const table = game.createTable(700000, 50, {
          play_mode: mode,
          robot_behavior: { enabled: false },
        });
        const ctx = { table, session, io, runtime: { env: "dev" as const }, send() {} };
        game.onJoin(ctx);
        game.tick(ctx);
        const hand = table.hand!;
        assert.ok(hand);
        const cards = visibleCards(hand, table.rules);
        assert.equal(cards.publicCards.filter((card) => card >= 0).length, visible);
        assert.equal(
          cards.bankerCards.every((card) => card >= 0),
          mode !== 5,
        );
        assert.equal(new Set(hand.dealt).size, 9);
        assert.equal(hand.publicIndices.size, 0);
        const rank = hand.playerRank,
          board = hand.board,
          rule = table.rules,
          bets = table.playerBets;
        const area = hand.winningAreas.at(-1)!;
        const expected = Math.floor(100 * rule.betAreaOdds[area]);
        table.state = 2;
        table.phaseEndsAt = now + 20000;
        assert.equal(
          game.placeBet(ctx, { roomType: 50, params: [{ areaId: area, total: 100 }] }),
          true,
        );
        table.state = 4;
        table.phaseEndsAt = now - 1;
        const task = game.tick(ctx);
        assert.ok(task);
        await began;
        runtime.write(1);
        const { default: next } = (await runtime.load(
          7,
          1,
        )) as typeof import("../../../../game-server/src/games/hundred-holdem/index.ts");
        next.config = { ...next.config, betSeconds: 1, fallbackOdds: { [area]: 999 } };
        assert.equal(next.tick(ctx), task);
        assert.equal(table.hundredCycleTask, task);
        assert.equal(table.hand, hand);
        assert.equal(hand.playerRank, rank);
        assert.equal(hand.board, board);
        assert.equal(table.rules, rule);
        assert.equal(table.playerBets, bets);
        assert.deepEqual(visibleCards(hand, table.rules), cards);
        assert.equal(credits, 1);
        release();
        await task;
        assert.equal(session.wallet, 10000 + expected);
        assert.equal(credits, 1);
        assert.equal(hand.settled, true);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(hand.settlements!.get(42)!.realScore, expected);
        assert.equal(await next.engine.settleRound(ctx), false);
        assert.equal(credits, 1);
        assert.equal(table.playerBets, bets);
        assert.equal(hand.playerRank, rank);
      } finally {
        release();
        runtime.close();
      }
    },
  );
