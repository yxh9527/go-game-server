import assert from "node:assert/strict";
import test from "node:test";
import { fixtureGameContext } from "../../fixtures/game-context";
import type { CardShoeEngine } from "../../../game-server/src/core/hundred/card-shoe/types";
import type { TableIO } from "../../../game-server/src/core/game-types";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame";

for (const family of ["baccarat", "dragon-tiger"] as const)
  test(
    "typed " +
      family +
      " coalesces payout without changing the live room or player context",
    async () => {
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
        const game = family === "baccarat" ? new BaccaratGame() : new DragonTigerGame();
        const table = game.createTable(700000, family === "baccarat" ? 58 : 59, {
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
        game.enter(table, session);
        assert.equal(game.placeBet(ctx, { params: [{ areaId: 1, total: 100 }] }), true);
        const engine = game.engine as CardShoeEngine<typeof table>;
        engine.applyCycle(io, table, 3);
        engine.applyCycle(io, table, 4);
        const hand = table.preparedHand,
          result = table.lastResult,
          config = table.config;
        const snapshot = game.multiRoomSnapshot(table, session),
          phases = game.phasesFor(table);
        table.hundredPhaseIndex = phases.findIndex((phase) => phase.state === 4);
        table.phaseEndsAt = Date.now() - 1;
        const task = game.tick(ctx);
        assert.ok(task);
        await began;
        assert.equal(game.tick(ctx), task);
        assert.equal(table.hundredCycleTask, task);
        assert.equal(table.config, config);
        assert.equal(table.deck, deck);
        assert.equal(table.playerBets, bets);
        assert.equal(table.playerSessions, sessions);
        assert.equal(sessions.get(42), session);
        assert.equal(session.ws, socket);
        assert.equal(table.preparedHand, hand);
        assert.equal(table.lastResult, result);
        assert.deepEqual(game.multiRoomSnapshot(table, session).myBets, snapshot.myBets);
        release();
        await task;
        assert.equal(credits, 1);
        assert.equal(saves, 1);
        assert.equal(session.wallet, 10100);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(result!.settled, true);
        await engine.applyCycle(io, table, 6);
        assert.equal(credits, 1);
        assert.equal(saves, 1);
        assert.equal(table.playerBets, bets);
        assert.equal(session.ws, socket);
      } finally {
        release();
      }
    },
  );
