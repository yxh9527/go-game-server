import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";
import type { BairenEngineIO } from "../../../game-server/src/core/bairen-engine-types.ts";
import type { BairenSession } from "../../../game-server/src/core/bairen-entry-types.ts";
import type { TurntableGame } from "../../../game-server/src/core/TurntableGame.ts";
import { betNet } from "../../../game-server/src/core/turntable-rules.ts";

for (const [type, name] of [
  [53, "arcade-bcbm"],
  [54, "arcade-slwh"],
  [55, "arcade-fqzs"],
  [56, "arcade-mjzl"],
  [57, "arcade-qwby"],
] as const)
  test(
    "typed " +
      name +
      " keeps accepted results and completed payouts through replacement, then applies new wheel policy next round",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.42);
      const hot = historyFixture(
        [
          "core/HundredGame",
          "core/BairenGame",
          "core/bairen-engine",
          "core/TurntableGame",
          "core/turntable-rules",
          "core/turntable-engine",
          "games/" + name + "/config",
          "games/" + name + "/index",
        ].map((file) =>
          fileURLToPath(new URL("../../../game-server/src/" + file + ".ts", import.meta.url)),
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
        const { default: game } = (await hot.load(7, 0)) as { default: TurntableGame };
        const { BairenGame } = (await hot.load(
          1,
          0,
        )) as typeof import("../../../game-server/src/core/BairenGame.ts");
        assert.equal(game.createTable, BairenGame.prototype.createTable);
        const row = { room_type: type, game_room_config_id: type + 50, room_index: 0 };
        const table = game.createTable(700000, type, row),
          runtime = { env: "dev" as const, configs: [row] };
        const ctx = { table, session: first, io, runtime, send() {} };
        game.onJoin(ctx);
        game.onJoin({ ...ctx, session: second });
        game.tick(ctx);
        const hand = table.hand!,
          rules = table.rules,
          outer = table.defaultOuter,
          inner = table.defaultInner,
          odds = hand.areaOdds,
          bets = table.playerBets;
        const area = hand.winningAreas[0],
          expected = betNet(hand, { areaId: area, total: 1000 }, odds);
        assert.equal(table.state, 2);
        assert.equal(outer.length, 24);
        assert.equal(inner.length, 24);
        const body = { roomType: type, params: [{ areaId: area, total: 1000 }] };
        assert.equal(game.placeBet(ctx, body), true);
        assert.equal(game.placeBet({ ...ctx, session: second }, body), true);
        table.state = 4;
        table.phaseEndsAt = now - 1;
        const task = game.tick(ctx);
        assert.ok(task);
        await began;
        const ledger = hand.settlements!,
          receipt = ledger.get(42),
          road = table.ways[2].ways;
        hot.write(1);
        const { default: next } = (await hot.load(7, 1)) as { default: TurntableGame };
        const newOuter = Array<number>(24).fill(4),
          newInner = Array<number>(24).fill(2);
        Object.assign(row, {
          payload: { defaultOuter: newOuter, defaultInner: newInner, betAreaOdds: { [area]: 2 } },
        });
        assert.equal(next.tick(ctx), task);
        assert.equal(table.hand, hand);
        assert.equal(table.rules, rules);
        assert.equal(table.defaultOuter, outer);
        assert.equal(table.defaultInner, inner);
        assert.equal(hand.areaOdds, odds);
        release();
        await assert.rejects(task, /credit rejected/);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(hand.settlements!.get(42), receipt);
        reject = false;
        await next.tick(ctx);
        assert.deepEqual(paid, [42, 43, 43]);
        assert.equal(first.wallet, 100000 + expected);
        assert.equal(second.wallet, 100000 + expected);
        assert.equal(table.ways[2].ways, road);
        assert.equal(road.length, 1);
        assert.equal(hand.settled, true);
        assert.equal(table.playerBets, bets);
        assert.equal(table.rules, rules);
        assert.equal(hand.areaOdds, odds);
        assert.equal(table.outerIndex, hand.outerIndex);
        assert.equal(table.innerIndex, hand.innerIndex);
        now = table.phaseEndsAt + 1;
        await next.tick(ctx);
        now = table.phaseEndsAt + 1;
        await next.tick(ctx);
        now = table.phaseEndsAt + 1;
        await next.tick(ctx);
        assert.equal(table.hand, null);
        now++;
        await next.tick(ctx);
        assert.notEqual(table.hand, hand);
        assert.equal(table.state, 2);
        assert.equal(table.inning, 2);
        assert.deepEqual(table.defaultOuter, newOuter);
        assert.deepEqual(table.defaultInner, newInner);
        assert.equal(table.hand!.outerValue, 4);
        assert.equal(table.hand!.innerValue, 2);
        assert.equal(table.hand!.areaOdds[area], 2);
        assert.notEqual(table.rules, rules);
        assert.equal(bets.size, 0);
        assert.deepEqual(paid, [42, 43, 43]);
      } finally {
        release();
        hot.close();
      }
    },
  );
