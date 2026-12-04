import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";

for (const scenario of [
  { name: "odd main stake on a tie", mode: 0, dragon: 0, tiger: 13, stake: 101, net: -51 },
  { name: "frozen bright odds", mode: 3, dragon: 5, tiger: 0, stake: 100, net: 147 },
])
  test(
    "typed dragon-tiger preserves " +
      scenario.name +
      " and credited progress across a hot replacement and failed save",
    async () => {
      const runtime = historyFixture(
        ["engine", "rules", "odds", "config", "DragonTigerGame"].map((name) =>
          fileURLToPath(
            new URL("../../../game-server/src/games/dragon-tiger/" + name + ".ts", import.meta.url),
          ),
        ),
      );
      let release!: () => void,
        started!: () => void,
        credits = 0,
        saves = 0;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      const session = { userId: 42, wallet: 10000 };
      const io: TableIO = {
        wallet: {
          debit(player: { wallet: number }, amount: number) {
            player.wallet -= amount;
            return { ok: true };
          },
          credit(player: { wallet: number }, amount: number) {
            credits++;
            player.wallet += amount;
            return { ok: true };
          },
          async persist() {
            saves++;
            if (saves === 1) {
              started();
              await gate;
              throw new Error("test save unavailable");
            }
          },
        },
        broadcast() {},
        sendUser() {},
        send() {},
        forEachPlayer(visit) {
          visit(session);
        },
      };
      try {
        runtime.write(0);
        const old = (await runtime.load(
          0,
          0,
        )) as typeof import("../../../game-server/src/games/dragon-tiger/engine.ts");
        const { default: game } = (await runtime.load(
          4,
          0,
        )) as typeof import("../../../game-server/src/games/dragon-tiger/DragonTigerGame.ts");
        const table = game.createTable(700000, 59, {
          play_mode: scenario.mode,
          robot_behavior: { enabled: false },
        });
        table.deck = [
          scenario.dragon,
          scenario.tiger,
          ...Array.from({ length: 52 }, (_, id) => id).filter(
            (id) => id !== scenario.dragon && id !== scenario.tiger,
          ),
        ];
        const deck = table.deck,
          bets = table.playerBets;
        const ctx = fixtureGameContext({
          table,
          session,
          io,
          runtime: { env: "dev", wallet: io.wallet },
          send() {},
        });
        game.enter(table, session);
        old.applyCycle(io, table, 0);
        const hand = table.preparedHand,
          prices = hand!.areaOdds,
          quote = old.currentOdds(table);
        assert.ok(hand);
        assert.equal(
          game.placeBet(ctx, {
            roomId: table.roomId,
            roomType: 59,
            params: [{ areaId: 1, total: scenario.stake }],
          }),
          true,
        );
        old.applyCycle(io, table, 3);
        old.applyCycle(io, table, 4);
        const result = table.lastResult;
        assert.ok(result);
        const first = old.applyCycle(io, table, 6);
        assert.ok(first);
        await began;
        assert.equal(credits, 1);
        assert.equal(session.wallet, 10000 + scenario.net);
        runtime.write(1);
        const next = (await runtime.load(0, 1)) as typeof old;
        table.config = { ...table.config, odds: { 1: 999 } };
        next.migrateTable(table);
        assert.equal(next.prepareHand(io, table), hand);
        assert.equal(hand.areaOdds, prices);
        assert.deepEqual(next.currentOdds(table), quote);
        assert.equal(next.applyCycle(io, table, 6), first);
        assert.throws(() => next.applyCycle(io, table, 8), /unsettled/);
        assert.equal(table.deck, deck);
        assert.equal(table.playerBets, bets);
        release();
        await assert.rejects(first, /test save unavailable/);
        assert.equal(result.settlements?.get(42)?.credited, true);
        assert.equal(result.settlementTask, null);
        assert.equal(result.settled, undefined);
        await Promise.all([next.applyCycle(io, table, 6), next.applyCycle(io, table, 6)]);
        assert.equal(credits, 1);
        assert.equal(saves, 2);
        assert.equal(result.settled, true);
        assert.equal(session.wallet, 10000 + scenario.net);
        assert.deepEqual(next.enterSnapshot(table, session).showdownPoints, {
          dragon: [result.d],
          tiger: [result.t],
        });
        assert.equal(
          Object.hasOwn(next.multiRoomSnapshot(table, session), "showdownPoints"),
          false,
        );
        assert.equal(table.preparedHand, hand);
        assert.equal(table.lastResult, result);
      } finally {
        release();
        runtime.close();
      }
    },
  );
