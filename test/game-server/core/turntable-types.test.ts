import assert from "node:assert/strict";
import test from "node:test";
import type { TableIO } from "../../../game-server/src/core/game-types";
import type { BairenEngineIO } from "../../../game-server/src/core/bairen-engine-types";
import type { BairenSession } from "../../../game-server/src/core/bairen-entry-types";
import type { TurntableGame } from "../../../game-server/src/core/TurntableGame";
import { betNet } from "../../../game-server/src/core/turntable-rules";
import * as arcadeBcbmModule from "../../../game-server/src/games/arcade-bcbm/index";
import * as arcadeSlwhModule from "../../../game-server/src/games/arcade-slwh/index";
import * as arcadeFqzsModule from "../../../game-server/src/games/arcade-fqzs/index";
import * as arcadeMjzlModule from "../../../game-server/src/games/arcade-mjzl/index";
import * as arcadeQwbyModule from "../../../game-server/src/games/arcade-qwby/index";
import * as BairenGameModule from "../../../game-server/src/core/BairenGame";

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
      " keeps accepted results and completed payouts until the next round applies new wheel policy",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      t.mock.method(Math, "random", () => 0.42);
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
        const { default: game } = (({ "arcade-bcbm": arcadeBcbmModule, "arcade-slwh": arcadeSlwhModule, "arcade-fqzs": arcadeFqzsModule, "arcade-mjzl": arcadeMjzlModule, "arcade-qwby": arcadeQwbyModule })[name]) as { default: TurntableGame };
        const { BairenGame } = (BairenGameModule) as typeof import("../../../game-server/src/core/BairenGame");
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
        const { default: next } = (({ "arcade-bcbm": arcadeBcbmModule, "arcade-slwh": arcadeSlwhModule, "arcade-fqzs": arcadeFqzsModule, "arcade-mjzl": arcadeMjzlModule, "arcade-qwby": arcadeQwbyModule })[name]) as { default: TurntableGame };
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
      }
    },
  );
