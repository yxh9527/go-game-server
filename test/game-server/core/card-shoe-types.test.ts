import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import type {
  CardShoeEngine,
  CardShoeSettings,
} from "../../../game-server/src/core/card-shoe-types.ts";
import * as baccaratEngine from "../../../game-server/src/games/baccarat/engine.ts";
import * as dragonTigerEngine from "../../../game-server/src/games/dragon-tiger/engine.ts";
import baccaratConfig from "../../../game-server/src/games/baccarat/config.ts";
import dragonTigerConfig from "../../../game-server/src/games/dragon-tiger/config.ts";
import * as history from "../../../game-server/src/core/hundred-card-history.ts";

const families: {
  engine: typeof baccaratEngine | typeof dragonTigerEngine;
  config: CardShoeSettings;
  roomType: number;
}[] = [
  { engine: baccaratEngine, config: { ...baccaratConfig, kind: "hundred" }, roomType: 58 },
  { engine: dragonTigerEngine, config: { ...dragonTigerConfig, kind: "hundred" }, roomType: 59 },
];

for (const family of families)
  test(
    "typed " +
      family.config.id +
      " keeps the original banker wait, shoe and frozen hand across entry replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const runtime = historyFixture(
        ["HundredGame", "CardShoeGame"].map((name) =>
          fileURLToPath(new URL("../../../game-server/src/core/" + name + ".ts", import.meta.url)),
        ),
      );
      let release!: () => void,
        cycles = 0;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const broadcasts: number[] = [];
      try {
        runtime.write(0);
        const old = (await runtime.load(
          1,
          0,
        )) as typeof import("../../../game-server/src/core/CardShoeGame.ts");
        // This shared-factory fixture selects one known engine and supplies its original shoe fields.
        const selected = family.engine as unknown as CardShoeEngine;
        const engine: CardShoeEngine = {
          ...selected,
          applyCycle(...args) {
            cycles++;
            return selected.applyCycle(...args);
          },
        };
        const game = new old.CardShoeGame(family.config, engine, history);
        const table = game.createTable(700000, family.roomType, {
          play_mode: 0,
          robot_behavior: { enabled: false },
        });
        const deck = table.deck,
          bets = table.playerBets,
          config = table.config;
        const ctx = fixtureGameContext({
          table,
          session: { userId: 42, wallet: 10000 },
          io: {
            broadcast(id: number) {
              broadcasts.push(id);
            },
          },
          runtime: { registry: { getTable: () => table } },
        });
        // The room is waiting to start its next hand while the original banker
        // funds are still pending. No second boundary or shuffle may start.
        table.state = 0;
        table.hundredPhaseIndex = engine.phasesFor(table).findIndex((phase) => phase.state === 0);
        table.phaseEndsAt = now - 1;
        table.hundredBankers = { task: gate };
        const task = game.tick(ctx);
        assert.ok(task);
        assert.equal(table.hundredCycleTask, task);
        assert.equal(cycles, 0);
        assert.equal(table.preparedHand, undefined);
        assert.deepEqual(broadcasts, []);
        runtime.write(1);
        const next = (await runtime.load(1, 1)) as typeof old;
        const replacement = new next.CardShoeGame(
          { ...family.config, odds: { 1: 9 }, cutIndex: 1 },
          selected,
          history,
        );
        assert.equal(replacement.tick(ctx), task);
        assert.equal(table.config, config);
        assert.equal(table.deck, deck);
        assert.equal(table.playerBets, bets);
        release();
        await task;
        assert.equal(cycles, 1);
        assert.equal(table.state, 2);
        assert.equal(table.hundredCycleTask, null);
        assert.equal(table.phaseEndsAt, now + engine.phasesFor(table)[0].seconds * 1000);
        assert.equal(broadcasts.length, 2);
        const hand = table.preparedHand,
          prices = engine.currentOdds(table);
        assert.ok(hand);
        assert.equal(table.deck, deck);
        assert.equal(table.deckPos, 0);
        table.hundredBankers = undefined;
        replacement.beforeTick(ctx);
        assert.equal(table.preparedHand, hand);
        assert.equal(table.config, config);
        assert.deepEqual(engine.currentOdds(table), prices);
        assert.equal(table.playerBets, bets);
      } finally {
        release();
        runtime.close();
      }
    },
  );
