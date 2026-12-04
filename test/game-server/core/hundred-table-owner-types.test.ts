import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../fixtures/hot-history.mts";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame.ts";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame.ts";
import type {
  CardShoeEngine,
  CardShoeSettings,
} from "../../../game-server/src/core/card-shoe-types.ts";
import type { TableIO } from "../../../game-server/src/core/game-types.ts";

function fixture(family: "baccarat" | "dragon-tiger") {
  const game = family === "baccarat" ? new BaccaratGame() : new DragonTigerGame();
  const table = game.createTable(700000, family === "baccarat" ? 58 : 59, {
    play_mode: 4,
    robot_behavior: { enabled: false },
  });
  const session = { userId: 42, wallet: 1000000, name: "owner" },
    messages: { id: number; body: unknown }[] = [];
  let debits = 0,
    credits = 0;
  const io: TableIO = {
    wallet: {
      debit(player: { wallet: number }, amount: number) {
        debits++;
        player.wallet -= amount;
        return { ok: true };
      },
      credit(player: { wallet: number }, amount: number) {
        credits++;
        player.wallet += amount;
        return { ok: true };
      },
      async persist() {},
    },
    broadcast(id, body) {
      messages.push({ id, body });
    },
    sendUser() {},
    send() {},
    forEachPlayer(visit) {
      visit(session);
    },
  };
  const ctx = {
    table,
    session,
    io,
    send(id: number, body?: unknown) {
      messages.push({ id, body });
    },
  };
  game.enter(table, session);
  const runtime = historyFixture(
    ["core/hundred-table-owner", "games/baccarat/table-owner"].map((name) =>
      fileURLToPath(new URL("../../../game-server/src/" + name + ".ts", import.meta.url)),
    ),
  );
  return {
    game,
    table,
    ctx,
    session,
    io,
    messages,
    runtime,
    debits: () => debits,
    credits: () => credits,
  };
}

for (const family of ["baccarat", "dragon-tiger"] as const) {
  test(
    "typed " +
      family +
      " owner preserves pending settings, accepted bets and deferred handover across replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const f = fixture(family),
        { runtime, game, table, ctx, session, io } = f;
      try {
        runtime.write(0);
        const old = (await runtime.load(
          0,
          0,
        )) as typeof import("../../../game-server/src/core/hundred-table-owner.ts");
        old.enter(ctx, { vipTableMode: 0 });
        const owner = table.baccaratOwner!,
          settings = table.baccaratOwnerSettings!;
        table.deck =
          family === "baccarat"
            ? [3, 4, 26, 39, ...Array<number>(50).fill(9)]
            : [12, 0, ...Array.from({ length: 50 }, (_, i) => i + 1)];
        table.remainCardsNum = table.deck.length;
        assert.equal(game.placeBet(ctx, { params: [{ areaId: 1, total: 100 }] }), true);
        const bets = table.playerBets,
          mine = bets.get(42),
          deck = table.deck,
          hand = table.preparedHand;
        now += 601000;
        table.shoeHands = 30;
        const dealer = family === "baccarat" ? 201 : 401,
          bg = family === "baccarat" ? 5 : 60;
        old.handle(ctx, 6130, { betTime: 30, peekTime: 5, dealer, bg, newShoe: true });
        const pending = table.baccaratOwnerPending;
        assert.equal(old.privilege(table).betTime, 30);
        assert.equal(old.privilege(table).activeBetTime, 20);
        assert.equal(table.shuffleRequested, true);
        assert.equal(table.deck, deck);
        old.leave(ctx);
        assert.equal(owner.releasePending, true);
        runtime.write(1);
        const next = (await runtime.load(
          1,
          1,
        )) as typeof import("../../../game-server/src/games/baccarat/table-owner.ts");
        assert.equal(table.baccaratOwner, owner);
        assert.equal(table.baccaratOwnerSettings, settings);
        assert.equal(table.baccaratOwnerPending, pending);
        assert.equal(table.playerBets.get(42), mine);
        next.enter(ctx, { vipTableMode: 0 });
        assert.equal(owner.releasePending, false);
        next.leave(ctx);
        assert.equal(owner.releasePending, true);
        table.state = 4;
        table.hundredPhaseIndex = 3;
        table.phaseEndsAt = now + 10000;
        next.handle(ctx, 6132, {});
        const deadline = table.phaseEndsAt;
        now += 500;
        next.handle(ctx, 6132, {});
        assert.equal(table.phaseEndsAt, deadline);
        assert.equal(table.baccaratOwnerPeekFinished, table.inning + ":3");
        assert.equal(table.preparedHand, hand);
        assert.equal(table.playerBets, bets);
        assert.equal(f.debits(), 1);
        const engine = game.engine as CardShoeEngine<CardShoeSettings, typeof table>;
        engine.applyCycle(io, table, 4);
        await engine.applyCycle(io, table, 6);
        assert.equal(f.credits(), 1);
        assert.equal(session.wallet, 1000100);
        next.beforeRound(io, table);
        assert.equal(table.baccaratOwner, null);
        assert.equal(table.baccaratOwnerPending, undefined);
        assert.equal(table.baccaratOwnerSettings, settings);
        assert.equal(next.privilege(table).activeBetTime, 30);
        assert.equal(next.privilege(table).activePeekTime, 5);
        assert.equal(next.privilege(table).activeDealer, dealer);
        assert.equal(next.privilege(table).activeBg, bg);
        const count = f.messages.length;
        old.beforeRound(io, table);
        assert.equal(f.messages.length, count);
        engine.applyCycle(io, table, 8);
        assert.equal(f.credits(), 1);
      } finally {
        runtime.close();
      }
    },
  );

  test(
    "typed " +
      family +
      " owner rejects invalid and unauthorized setting batches before changing accepted state",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const f = fixture(family),
        { runtime, table, ctx } = f;
      try {
        runtime.write(0);
        const owner = (await runtime.load(
          0,
          0,
        )) as typeof import("../../../game-server/src/core/hundred-table-owner.ts");
        owner.enter(ctx, { vipTableMode: 0 });
        now += 601000;
        table.shoeHands = 30;
        const current = table.baccaratOwner!,
          settings = table.baccaratOwnerSettings,
          appearanceAt = current.appearanceAt;
        for (const body of [
          null,
          [],
          false,
          "bad",
          { roomId: 999 },
          { betTime: "30" },
          { peekTime: "5" },
          { betTime: 30, newShoe: true, bg: 999 },
          { betTime: 30, dealer: "201" },
        ]) {
          owner.handle(ctx, 6130, body);
          assert.equal(table.baccaratOwner, current);
          assert.equal(table.baccaratOwnerSettings, settings);
          assert.equal(table.baccaratOwnerPending, undefined);
          assert.equal(table.shuffleRequested, undefined);
          assert.equal(current.appearanceAt, appearanceAt);
        }
        owner.handle({ ...ctx, session: { userId: 43, wallet: 1000000 } }, 6130, {
          betTime: 30,
          newShoe: true,
        });
        assert.equal(table.baccaratOwnerPending, undefined);
        assert.equal(table.shuffleRequested, undefined);
        assert.equal(f.debits(), 0);
        assert.equal(f.credits(), 0);
        assert.equal(table.playerBets.size, 0);
        assert.equal(owner.handle(ctx, 9999, {}), false);
      } finally {
        runtime.close();
      }
    },
  );
}
