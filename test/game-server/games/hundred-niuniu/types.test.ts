import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import type { TableIO } from "../../../../game-server/src/core/game-types.ts";
import type { BairenEngineIO } from "../../../../game-server/src/core/bairen-engine-types.ts";
import type { BairenSession } from "../../../../game-server/src/core/bairen-entry-types.ts";
import { visibleCards, betNet } from "../../../../game-server/src/games/hundred-niuniu/hand.ts";

for (const [mode, count, factor] of [
  [1, 3, 10],
  [2, 4, 10],
  [3, 2, 10],
  [4, 1, 10],
  [5, 0, 10],
  [5, 0, 1],
])
  test(
    "typed hundred niuniu mode " +
      mode +
      " preserves the original " +
      factor +
      " stake reserve and payout responsibility across replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.43);
      const runtime = historyFixture(
        [
          "core/HundredGame",
          "core/BairenGame",
          "core/bairen-engine",
          "games/hundred-niuniu/config",
          "games/hundred-niuniu/hand",
          "games/hundred-niuniu/engine",
          "games/hundred-niuniu/HundredNiuniuGame",
          "games/hundred-niuniu/index",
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
      const payouts: { uid: number; amount: number }[] = [],
        debits: number[] = [];
      const io: TableIO & BairenEngineIO = {
        wallet: {
          debit(player: BairenSession, amount: number) {
            debits.push(amount);
            player.wallet! -= amount;
            return { ok: true };
          },
          async credit(player: BairenSession, amount: number) {
            payouts.push({ uid: player.userId, amount });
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
        )) as typeof import("../../../../game-server/src/games/hundred-niuniu/index.ts");
        const { BairenGame } = (await runtime.load(
          1,
          0,
        )) as typeof import("../../../../game-server/src/core/BairenGame.ts");
        assert.equal(game.createTable, BairenGame.prototype.createTable);
        const table = game.createTable(700000, 52, {
          play_mode: mode,
          robot_behavior: { enabled: false },
        });
        const ctx = { table, session: first, io, runtime: { env: "dev" as const }, send() {} };
        game.onJoin(ctx);
        game.onJoin({ ...ctx, session: second });
        game.tick(ctx);
        const hand = table.hand!;
        assert.ok(hand);
        hand.betReserveFactor = factor;
        const visible = visibleCards(hand, table.rules);
        for (const cards of Object.values(visible))
          assert.equal(cards.filter((card) => card >= 0).length, count);
        assert.equal(new Set(hand.dealt).size, 20);
        const cards = hand.cards,
          ranks = hand.ranks,
          odds = hand.areaOdds!,
          special = hand.specialPayoutMultiple,
          rule = table.rules,
          bets = table.playerBets;
        const area = hand.winningAreas[0],
          expected = betNet(hand, { areaId: area, total: 100 }, odds);
        assert.ok(expected >= 0);
        table.state = 2;
        table.phaseEndsAt = now + 20000;
        const body = { roomType: 52, params: [{ areaId: area, total: 100 }] };
        assert.equal(game.placeBet(ctx, body), true);
        assert.equal(game.placeBet({ ...ctx, session: second }, body), true);
        assert.deepEqual(debits, [factor * 100, factor * 100]);
        table.state = 4;
        table.phaseEndsAt = now - 1;
        const task = game.tick(ctx);
        assert.ok(task);
        await began;
        const settlements = hand.settlements!,
          receipt = settlements.get(42),
          road = table.ways[2].ways;
        assert.equal(first.wallet, 100000 + expected);
        assert.equal(second.wallet, 100000 - factor * 100);
        runtime.write(1);
        const { default: next } = (await runtime.load(
          7,
          1,
        )) as typeof import("../../../../game-server/src/games/hundred-niuniu/index.ts");
        next.config = { ...next.config, betBalanceFactor: 3 };
        table.rules.specialPayoutMultiple = 1;
        table.rules.betAreaOdds = {};
        assert.equal(next.tick(ctx), task);
        assert.equal(table.hand, hand);
        assert.equal(hand.areaOdds, odds);
        assert.equal(hand.cards, cards);
        assert.equal(hand.ranks, ranks);
        assert.equal(table.rules, rule);
        assert.equal(table.playerBets, bets);
        assert.equal(hand.specialPayoutMultiple, special);
        assert.equal(hand.betReserveFactor, factor);
        assert.deepEqual(visibleCards(hand, rule), visible);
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
        assert.deepEqual(payouts, [
          { uid: 42, amount: factor * 100 + expected },
          { uid: 43, amount: factor * 100 + expected },
          { uid: 43, amount: factor * 100 + expected },
        ]);
        assert.equal(table.ways[2].ways, road);
        assert.equal(road.length, 1);
        assert.equal(hand.settled, true);
        assert.equal(table.playerBets, bets);
        assert.equal(hand.areaOdds, odds);
        assert.equal(hand.cards, cards);
        assert.equal(await game.engine.settleRound(ctx), false);
        assert.equal(payouts.length, 3);
      } finally {
        release();
        runtime.close();
      }
    },
  );
