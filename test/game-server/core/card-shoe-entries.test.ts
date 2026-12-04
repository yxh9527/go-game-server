import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import type {
  CardShoeEngine,
  CardShoeSettings,
} from "../../../game-server/src/core/card-shoe-types.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";

for (const family of ["baccarat", "dragon-tiger"] as const)
  test(
    "typed " +
      family +
      " wrapper preserves the shared factory, room and pending cycle across replacement",
    async () => {
      const className = family === "baccarat" ? "BaccaratGame" : "DragonTigerGame";
      const runtime = historyFixture(
        [
          "core/HundredGame",
          "core/CardShoeGame",
          "games/" + family + "/" + className,
          "games/" + family + "/index",
          "games/" + family + "/engine",
          "games/" + family + "/config",
          "games/" + family + "/rules",
          "games/" + family + "/odds",
        ].map((name) =>
          fileURLToPath(new URL("../../../game-server/src/" + name + ".ts", import.meta.url)),
        ),
      );
      type GameModule =
        | typeof import("../../../game-server/src/games/baccarat/index.ts")
        | typeof import("../../../game-server/src/games/dragon-tiger/index.ts");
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
      const socket = {},
        session = { userId: 42, wallet: 10000, ws: socket };
      const io: TableIO = {
        wallet: {
          debit(player: { wallet: number }, amount: number) {
            player.wallet -= amount;
            return { ok: true };
          },
          async credit(player: { wallet: number }, amount: number) {
            credits++;
            started();
            await gate;
            player.wallet += amount;
            return { ok: true };
          },
          async persist() {
            saves++;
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
        const { default: old } = (await runtime.load(3, 0)) as GameModule;
        const base = (await runtime.load(
          1,
          0,
        )) as typeof import("../../../game-server/src/core/CardShoeGame.ts");
        assert.equal(old.createTable, base.CardShoeGame.prototype.createTable);
        assert.equal(old.enterSnapshot, base.CardShoeGame.prototype.enterSnapshot);
        assert.equal(old.buildConf, base.CardShoeGame.prototype.buildConf);
        const table = old.createTable(700000, family === "baccarat" ? 58 : 59, {
          play_mode: 0,
          robot_behavior: { enabled: false },
        });
        table.deck =
          family === "baccarat"
            ? [3, 4, 26, 39, ...Array<number>(50).fill(9)]
            : [12, 0, ...Array.from({ length: 50 }, (_, i) => i + 1)];
        table.remainCardsNum = table.deck.length;
        const deck = table.deck,
          bets = table.playerBets,
          sessions = table.playerSessions;
        const ctx = fixtureGameContext({
          table,
          session,
          io,
          runtime: { env: "dev", wallet: io.wallet, registry: { getTable: () => table } },
          send() {},
        });
        old.enter(table, session);
        assert.equal(old.placeBet(ctx, { params: [{ areaId: 1, total: 100 }] }), true);
        const engine = old.engine as CardShoeEngine<CardShoeSettings, typeof table>;
        engine.applyCycle(io, table, 3);
        engine.applyCycle(io, table, 4);
        const hand = table.preparedHand,
          result = table.lastResult,
          config = table.config;
        const snapshot = old.multiRoomSnapshot(table, session),
          phases = old.phasesFor(table);
        table.hundredPhaseIndex = phases.findIndex((phase) => phase.state === 4);
        table.phaseEndsAt = Date.now() - 1;
        const task = old.tick(ctx);
        assert.ok(task);
        await began;
        runtime.write(1);
        const { default: next } = (await runtime.load(3, 1)) as GameModule;
        const nextBase = (await runtime.load(1, 1)) as typeof base;
        assert.notEqual(next, old);
        assert.equal(next.createTable, nextBase.CardShoeGame.prototype.createTable);
        assert.equal(next.tick(ctx), task);
        assert.equal(table.hundredCycleTask, task);
        assert.equal(table.config, config);
        assert.equal(table.deck, deck);
        assert.equal(table.playerBets, bets);
        assert.equal(table.playerSessions, sessions);
        assert.equal(sessions.get(42), session);
        assert.equal(session.ws, socket);
        assert.equal(table.preparedHand, hand);
        assert.equal(table.lastResult, result);
        assert.deepEqual(next.multiRoomSnapshot(table, session).myBets, snapshot.myBets);
        release();
        await task;
        assert.equal(credits, 1);
        assert.equal(saves, 1);
        assert.equal(session.wallet, 10100);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(result!.settled, true);
        await (next.engine as CardShoeEngine<CardShoeSettings, typeof table>).applyCycle(
          io,
          table,
          6,
        );
        assert.equal(credits, 1);
        assert.equal(saves, 1);
        assert.equal(table.playerBets, bets);
        assert.equal(session.ws, socket);
      } finally {
        release();
        runtime.close();
      }
    },
  );
