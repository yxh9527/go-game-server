import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import type { TableIO } from "../../../../game-server/src/core/game-types.ts";
import type { BairenEngineIO } from "../../../../game-server/src/core/bairen-engine-types.ts";
import type { BairenSession } from "../../../../game-server/src/core/bairen-entry-types.ts";
import {
  visibleCards,
  betNet,
  conditionalOutcomes,
} from "../../../../game-server/src/games/hundred-mahjong/hand.ts";

for (const mode of [0, 1])
  test(
    "typed hundred mahjong alias " +
      mode +
      " retains public tiles, exact quotes and paid progress across wrapper replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.42);
      const hot = historyFixture(
        [
          "core/HundredGame",
          "core/BairenGame",
          "core/bairen-engine",
          "games/hundred-mahjong/config",
          "games/hundred-mahjong/hand",
          "games/hundred-mahjong/engine",
          "games/hundred-mahjong/HundredMahjongGame",
          "games/hundred-mahjong/index",
        ].map((name) =>
          fileURLToPath(new URL("../../../../game-server/src/" + name + ".ts", import.meta.url)),
        ),
      );
      const first: BairenSession = { userId: 42, wallet: 100000 },
        second: BairenSession = { userId: 43, wallet: 100000 };
      let release!: () => void,
        started!: () => void,
        reject = true;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const paid: number[] = [];
      const io: TableIO & BairenEngineIO = {
        wallet: {
          debit(player: BairenSession, amount: number) {
            player.wallet! -= amount;
            return { ok: true };
          },
          async credit(player: BairenSession, amount: number) {
            paid.push(player.userId);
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
        hot.write(0);
        const { default: game } = (await hot.load(
          7,
          0,
        )) as typeof import("../../../../game-server/src/games/hundred-mahjong/index.ts");
        const { BairenGame } = (await hot.load(
          1,
          0,
        )) as typeof import("../../../../game-server/src/core/BairenGame.ts");
        assert.equal(game.createTable, BairenGame.prototype.createTable);
        const table = game.createTable(700000, 62, {
          play_mode: mode,
          robot_behavior: { enabled: false },
        });
        const ctx = { table, session: first, io, runtime: { env: "dev" as const }, send() {} };
        game.onJoin(ctx);
        game.onJoin({ ...ctx, session: second });
        game.tick(ctx);
        const hand = table.hand!;
        assert.ok(hand);
        assert.equal(table.playMode, 1);
        const player = hand.player,
          banker = hand.banker,
          odds = hand.areaOdds!,
          rules = table.rules,
          bets = table.playerBets;
        const visible = visibleCards(hand),
          distribution = conditionalOutcomes(player[0], banker[0]);
        assert.deepEqual(visible, { playerCards: [player[0], -1], bankerCards: [banker[0], -1] });
        assert.equal(distribution.total, 38 * 37);
        for (const [id, value] of Object.entries(odds)) {
          const area = Number(id);
          assert.equal(
            value,
            distribution.wins[area]
              ? Math.floor(
                  ((distribution.total - distribution.wins[area] - distribution.ties[area]) *
                    1000) /
                    distribution.wins[area],
                ) / 1000
              : -1,
          );
        }
        const area = hand.winningAreas.find((area) => odds[area] > 0)!;
        assert.ok(area);
        const expected = betNet(hand, { areaId: area, total: 1000 }, odds);
        table.state = 2;
        table.phaseEndsAt = now + 20000;
        const body = { roomType: 62, params: [{ areaId: area, total: 1000 }] };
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
        hot.write(1);
        const { default: next } = (await hot.load(
          7,
          1,
        )) as typeof import("../../../../game-server/src/games/hundred-mahjong/index.ts");
        next.config = { ...next.config, betBalanceFactor: 9 };
        table.rules.betAreaOdds = { 1: 999 };
        assert.equal(next.tick(ctx), task);
        assert.equal(table.hand, hand);
        assert.equal(hand.areaOdds, odds);
        assert.equal(hand.player, player);
        assert.equal(hand.banker, banker);
        assert.equal(table.rules, rules);
        assert.equal(table.playerBets, bets);
        assert.deepEqual(visibleCards(hand), visible);
        release();
        await assert.rejects(task, /credit rejected/);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(hand.settling, false);
        assert.equal(hand.settled, undefined);
        reject = false;
        await next.tick(ctx);
        assert.equal(hand.settlements!.get(42), receipt);
        assert.deepEqual(paid, [42, 43, 43]);
        assert.equal(first.wallet, 100000 + expected);
        assert.equal(second.wallet, 100000 + expected);
        assert.equal(table.ways[1].ways, road);
        assert.equal(road.length, 1);
        assert.equal(hand.settled, true);
        assert.equal(hand.areaOdds, odds);
        assert.equal(hand.player, player);
        assert.equal(table.playerBets, bets);
        assert.equal(await game.engine.settleRound(ctx), false);
        assert.equal(paid.length, 3);
      } finally {
        release();
        hot.close();
      }
    },
  );
