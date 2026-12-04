import assert from "node:assert/strict";
import test from "node:test";
import type { TableIO } from "../../../../game-server/src/core/game-types";
import type { BairenSession } from "../../../../game-server/src/core/bairen-entry-types";
import type { BairenEngineIO } from "../../../../game-server/src/core/bairen-engine-types";
import { visibleCards } from "../../../../game-server/src/games/hundred-holdem/hand";
import { HundredHoldemGame } from "../../../../game-server/src/games/hundred-holdem/HundredHoldemGame";
import * as BairenGameModule from "../../../../game-server/src/core/BairenGame";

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
      " keeps original disclosure, rankings and settlement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.42);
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
        const game = new HundredHoldemGame();
        const { BairenGame } = (BairenGameModule) as typeof import("../../../../game-server/src/core/BairenGame");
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
        game.config = { ...game.config, betSeconds: 1, fallbackOdds: { [area]: 999 } };
        assert.equal(game.tick(ctx), task);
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
        assert.equal(await game.engine.settleRound(ctx), false);
        assert.equal(credits, 1);
        assert.equal(table.playerBets, bets);
        assert.equal(hand.playerRank, rank);
      } finally {
        release();
      }
    },
  );
