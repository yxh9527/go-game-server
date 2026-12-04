import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import type { TableIO } from "../../../../game-server/src/core/game-types.ts";
import type { BairenEngineIO } from "../../../../game-server/src/core/bairen-engine-types.ts";
import type { BairenSession } from "../../../../game-server/src/core/bairen-entry-types.ts";
import { visibleCards } from "../../../../game-server/src/games/hundred-zjh/hand.ts";

for (const [mode, redCount, blackCount] of [
  [1, 1, 1],
  [2, 2, 1],
  [3, 2, 2],
  [4, 3, 1],
  [5, 0, 0],
])
  test(
    "typed hundred zjh mode " +
      mode +
      " preserves original cards, odds and completed settlement progress across wrapper replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.42);
      const runtime = historyFixture(
        [
          "core/HundredGame",
          "core/BairenGame",
          "core/bairen-engine",
          "games/hundred-zjh/config",
          "games/hundred-zjh/hand",
          "games/hundred-zjh/engine",
          "games/hundred-zjh/HundredZjhGame",
          "games/hundred-zjh/index",
        ].map((name) =>
          fileURLToPath(new URL("../../../../game-server/src/" + name + ".ts", import.meta.url)),
        ),
      );
      const first: BairenSession = { userId: 42, wallet: 100000 },
        second: BairenSession = { userId: 43, wallet: 100000 };
      let release!: () => void,
        started!: () => void,
        attempts = 0,
        reject = true;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const players: number[] = [];
      const io: TableIO & BairenEngineIO = {
        wallet: {
          debit(player: BairenSession, amount: number) {
            player.wallet! -= amount;
            return { ok: true };
          },
          async credit(player: BairenSession, amount: number) {
            attempts++;
            players.push(player.userId);
            if (player === second && reject) {
              started();
              await gate;
              return { ok: false };
            }
            player.wallet! += amount;
            return { ok: true };
          },
          async persist() {},
        },
        broadcast() {},
        send() {},
        sendUser() {},
        forEachPlayer(visit) {
          visit(first);
          visit(second);
        },
      };
      try {
        runtime.write(0);
        const { default: game } = (await runtime.load(
          7,
          0,
        )) as typeof import("../../../../game-server/src/games/hundred-zjh/index.ts");
        const { BairenGame } = (await runtime.load(
          1,
          0,
        )) as typeof import("../../../../game-server/src/core/BairenGame.ts");
        assert.equal(game.createTable, BairenGame.prototype.createTable);
        const table = game.createTable(700000, 51, {
          play_mode: mode,
          robot_behavior: { enabled: false },
        });
        const ctx = { table, session: first, io, runtime: { env: "dev" as const }, send() {} };
        game.onJoin(ctx);
        game.onJoin({ ...ctx, session: second });
        game.tick(ctx);
        const hand = table.hand!;
        assert.ok(hand);
        const cards = visibleCards(hand, table.rules);
        assert.equal(cards.bankerCards.filter((card) => card >= 0).length, redCount);
        assert.equal(cards.playerCards.filter((card) => card >= 0).length, blackCount);
        assert.equal(new Set(hand.dealt).size, 6);
        const red = hand.red,
          rank = hand.redRank,
          odds = hand.areaOdds!,
          rule = table.rules,
          bets = table.playerBets;
        const area = hand.winningType + 2,
          expected = Math.floor(1000 * odds[area]);
        assert.ok(odds[area] > 0);
        table.state = 2;
        table.phaseEndsAt = now + 20000;
        const body = { roomType: 51, params: [{ areaId: area, total: 1000 }] };
        assert.equal(game.placeBet(ctx, body), true);
        assert.equal(game.placeBet({ ...ctx, session: second }, body), true);
        table.state = 4;
        table.phaseEndsAt = now - 1;
        const task = game.tick(ctx);
        assert.ok(task);
        await began;
        const settlements = hand.settlements!,
          receipt = settlements.get(42),
          road = table.ways[1].ways;
        assert.equal(first.wallet, 100000 + expected);
        assert.equal(second.wallet, 99000);
        assert.equal(road.length, 1);
        runtime.write(1);
        const { default: next } = (await runtime.load(
          7,
          1,
        )) as typeof import("../../../../game-server/src/games/hundred-zjh/index.ts");
        next.config = { ...next.config, betBalanceFactor: 9 };
        assert.equal(next.tick(ctx), task);
        assert.equal(table.hand, hand);
        assert.equal(hand.areaOdds, odds);
        assert.equal(hand.red, red);
        assert.equal(hand.redRank, rank);
        assert.equal(table.rules, rule);
        assert.equal(table.playerBets, bets);
        assert.equal(hand.settlements, settlements);
        assert.deepEqual(visibleCards(hand, rule), cards);
        release();
        await assert.rejects(task, /credit rejected/);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(hand.settling, false);
        assert.equal(hand.settled, undefined);
        assert.equal(hand.settlements!.get(42), receipt);
        reject = false;
        const retry = next.tick(ctx);
        assert.ok(retry);
        await retry;
        assert.equal(first.wallet, 100000 + expected);
        assert.equal(second.wallet, 100000 + expected);
        assert.equal(attempts, 3);
        assert.deepEqual(players, [42, 43, 43]);
        assert.equal(hand.settled, true);
        assert.equal(table.ways[1].ways, road);
        assert.equal(road.length, 1);
        assert.equal(table.playerBets, bets);
        assert.equal(hand.areaOdds, odds);
        assert.equal(hand.red, red);
        assert.equal(await game.engine.settleRound(ctx), false);
        assert.equal(attempts, 3);
      } finally {
        release();
        runtime.close();
      }
    },
  );
