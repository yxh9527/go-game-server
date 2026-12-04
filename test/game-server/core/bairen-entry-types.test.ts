import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { fixtureGameContext } from "../../fixtures/game-context.ts";
import { createRegistry } from "../../../game-server/src/registry.ts";
import { seedRooms } from "../../../cache/rpc/seed.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";
import type {
  BairenSettings,
  BairenEntryEngine,
  BairenRulesForRoom,
} from "../../../game-server/src/core/bairen-entry-types.ts";
import holdemConfig, {
  roomRules as holdemRules,
} from "../../../game-server/src/games/hundred-holdem/config.ts";
import blackjackConfig, {
  roomRules as blackjackRules,
} from "../../../game-server/src/games/hundred-blackjack/config.ts";
import * as holdemEngine from "../../../game-server/src/games/hundred-holdem/engine.ts";
import * as blackjackEngine from "../../../game-server/src/games/hundred-blackjack/engine.ts";

const families: {
  config: BairenSettings;
  rules: BairenRulesForRoom;
  engine: BairenEntryEngine;
  roomType: number;
  mode: number;
}[] = [
  {
    config: { ...holdemConfig, kind: "hundred" },
    rules: holdemRules,
    engine: holdemEngine,
    roomType: 50,
    mode: 1,
  },
  {
    config: { ...blackjackConfig, kind: "hundred" },
    rules: blackjackRules,
    engine: blackjackEngine,
    roomType: 60,
    mode: 0,
  },
];

for (const family of families)
  test(
    "typed " +
      family.config.id +
      " base retains the original hand, wager and settlement wait across replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const runtime = historyFixture(
        ["HundredGame", "BairenGame"].map((name) =>
          fileURLToPath(new URL("../../../game-server/src/core/" + name + ".ts", import.meta.url)),
        ),
      );
      const session = { userId: 42, agentId: 7, wallet: 10000 };
      let release!: () => void,
        started!: () => void,
        debits = 0,
        credits = 0;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        began = new Promise<void>((resolve) => {
          started = resolve;
        });
      const io: TableIO = {
        wallet: {
          debit(player: { wallet: number }, amount: number) {
            debits++;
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
        runtime.write(0);
        const old = (await runtime.load(
          1,
          0,
        )) as typeof import("../../../game-server/src/core/BairenGame.ts");
        const base = (await runtime.load(
          0,
          0,
        )) as typeof import("../../../game-server/src/core/HundredGame.ts");
        const game = new old.BairenGame(family.config, family.engine, family.rules);
        assert.equal(game.createTable, base.HundredGame.prototype.createTable);
        const row = seedRooms().find(
          (row) => row.room_type === family.roomType && row.play_mode === family.mode,
        )!;
        const table = game.createTable(
          Number(row.game_room_config_id) * 10000 + Number(row.room_index),
          family.roomType,
          row,
        );
        const registry = createRegistry();
        registry.setTable(table.roomId, table, 7, game.id);
        const ctx = fixtureGameContext({
          table,
          session,
          io,
          runtime: { env: "dev", registry, configs: seedRooms(), wallet: io.wallet },
          send() {},
        });
        game.onJoin(ctx);
        game.tick(ctx);
        table.state = 2;
        table.phaseEndsAt = now + 20000;
        Object.assign(table.hand!, { winningAreas: [1], tieAreas: [], areaOdds: { 1: 1 } });
        // The fixed winning area must agree with the actual holdem adapter's
        // winner; a random tie/board winner otherwise takes the refund branch.
        if (family.roomType === 50) Object.assign(table.hand!, { winner: "player" });
        assert.equal(
          game.placeBet(ctx, { roomType: family.roomType, params: [{ areaId: 1, total: 100 }] }),
          true,
        );
        const hand = table.hand,
          bets = table.playerBets,
          rules = table.rules,
          sessions = table.playerSessions,
          config = table.config;
        table.state = family.roomType === 60 ? 5 : 4;
        table.phaseEndsAt = now - 1;
        const task = game.tick(ctx);
        assert.ok(task);
        await began;
        runtime.write(1);
        const next = (await runtime.load(1, 1)) as typeof old;
        const replacement = new next.BairenGame(
          { ...family.config, betBalanceFactor: 9 },
          family.engine,
          family.rules,
        );
        assert.equal(replacement.tick(ctx), task);
        assert.equal(table.hundredCycleTask, task);
        assert.equal(table.hand, hand);
        assert.equal(table.rules, rules);
        assert.equal(table.config, config);
        assert.equal(hand!.betReserveFactor, 1);
        assert.equal(table.playerBets, bets);
        assert.equal(table.playerSessions, sessions);
        assert.equal(sessions.get(42), session);
        assert.equal(debits, 1);
        assert.equal(credits, 1);
        replacement.removeViewer(table, session);
        assert.equal(sessions.get(42), session);
        assert.equal(bets.get(42)![0].total, 100);
        release();
        await task;
        assert.equal(table.hundredCycleTask, null);
        assert.equal(table.hand, hand);
        assert.equal(hand!.settled, true);
        assert.equal(credits, 1);
        assert.equal(debits, 1);
        assert.equal(sessions.has(42), false);
        assert.equal(session.wallet, 10100);
        assert.equal(table.rules, rules);
        assert.equal(bets.get(42)![0].total, 100);
      } finally {
        release();
        runtime.close();
      }
    },
  );

test("typed bairen registration retains the selected room and keeps pending bettors through panel closure", async () => {
  const runtime = historyFixture([
    fileURLToPath(new URL("../../../game-server/src/core/BairenGame.ts", import.meta.url)),
  ]);
  try {
    runtime.write(0);
    const { BairenGame } = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../game-server/src/core/BairenGame.ts");
    const game = new BairenGame({ ...holdemConfig, kind: "hundred" }, holdemEngine, holdemRules);
    const rows = seedRooms(),
      row = rows.find((row) => row.room_type === 50 && row.play_mode === 1)!;
    const table = game.createTable(
        Number(row.game_room_config_id) * 10000 + Number(row.room_index),
        50,
        row,
      ),
      registry = createRegistry();
    registry.setTable(table.roomId, table, 7, game.id);
    const session = {
      userId: 42,
      agentId: 7,
      wallet: 10000,
      hundredInRoom: true,
      hundredRoomId: table.roomId,
      hundredGameId: game.id,
    };
    const io: TableIO = { broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {} };
    const ctx = fixtureGameContext({
      table,
      session,
      io,
      runtime: { env: "dev", registry, configs: rows },
      send() {},
    });
    game.registerRooms(ctx, { customData: 2, mulRoomTypeList: [{ roomType: 50 }] });
    const rooms = game.configuredRooms(ctx),
      other = rooms.find((room) => room !== table)!;
    other.playerBets.set(42, [{ areaId: 1, total: 100 }]);
    other.hand = { settled: false };
    assert.equal(rooms.length, 5);
    assert.equal(other.visitors.has(42), true);
    game.onMessage(ctx, 6124, {});
    assert.deepEqual([...(ctx.session.hundredRoomIds || [])], [table.roomId]);
    assert.equal(table.visitors.has(42), true);
    assert.equal(other.visitors.has(42), false);
    assert.equal(other.playerSessions.get(42), session);
    assert.equal(other.playerBets.get(42)![0].total, 100);
  } finally {
    runtime.close();
  }
});
