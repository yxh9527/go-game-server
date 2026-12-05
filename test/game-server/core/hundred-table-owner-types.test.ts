import assert from "node:assert/strict";
import test from "node:test";
import { BaccaratGame } from "../../../game-server/src/games/baccarat/BaccaratGame";
import { DragonTigerGame } from "../../../game-server/src/games/dragon-tiger/DragonTigerGame";
import type { CardShoeEngine } from "../../../game-server/src/core/hundred/card-shoe/types";
import type { TableIO } from "../../../game-server/src/core/game-types";
import * as hundredTableOwnerModule from "../../../game-server/src/core/hundred/card-shoe/table-owner";
import * as tableOwnerModule from "../../../game-server/src/games/baccarat/table-owner";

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
  return {
    game,
    table,
    ctx,
    session,
    io,
    messages,
    debits: () => debits,
    credits: () => credits,
  };
}

for (const family of ["baccarat", "dragon-tiger"] as const) {
  test(
    "typed " +
      family +
      " owner preserves pending settings and accepted bets through deferred handover",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const f = fixture(family),
        { game, table, ctx, session, io } = f;
      {
        const old = hundredTableOwnerModule;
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
        const next = tableOwnerModule;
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
        const engine = game.engine as CardShoeEngine<typeof table>;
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
      }
    },
  );

  test(
    "typed " +
      family +
      " owner rejects invalid and unauthorized setting batches before changing accepted state",
    (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const f = fixture(family),
        { table, ctx } = f;
      {
        const owner = hundredTableOwnerModule;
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
      }
    },
  );
}

test("VIP lobby and claim use the room's own policy without changing a neighbouring table", () => {
  const { game, table, ctx, session } = fixture("baccarat");
  const neighbour = game.createTable(710000, 58, { play_mode: 4 });
  table.config = {
    ...table.config,
    ownerDefaults: { betTime: 12, peekTime: 5, dealer: 8, bg: 3 },
    ownerMinBalance: session.wallet + 1,
    ownerBetTimes: [12, 18],
  };
  assert.deepEqual(game.lobbyVipTableData(table), { dealer: 8, bg: 3 });
  assert.equal(hundredTableOwnerModule.privilege(table).activeBetTime, 12);
  assert.equal(table.baccaratOwnerSettings, undefined);
  hundredTableOwnerModule.enter(ctx, { vipTableMode: 0 });
  assert.equal(table.baccaratOwner, undefined);
  // A room may override the game's minimum, without overriding the owner policy.
  table.cfg.vip_min_balance = session.wallet;
  hundredTableOwnerModule.enter(ctx, { vipTableMode: 0 });
  assert.equal(game.lobbyVipTableData(table)?.hostUid, session.userId);
  hundredTableOwnerModule.handle(ctx, 6130, { betTime: 30 });
  assert.equal(table.baccaratOwnerPending, undefined);
  hundredTableOwnerModule.handle(ctx, 6130, { betTime: 18 });
  assert.equal(hundredTableOwnerModule.privilege(table).betTime, 18);
  assert.equal(hundredTableOwnerModule.privilege(table).activeBetTime, 12);
  assert.deepEqual(game.lobbyVipTableData(neighbour), { dealer: 223, bg: 1 });
});

test("a shoe game can use a pre-deal, public bankers and robots on the same mode another release reserves for owners", async () => {
  const f = fixture("baccarat");
  const game = new BaccaratGame();
  game.config = {
    ...game.config,
    modes: {
      ...game.config.modes,
      4: { ...game.config.modes[0], openingDeal: { state: 1, cycle: 1, seconds: 8 } },
    },
  };
  const table = game.createTable(710001, 58, {
    play_mode: 4,
    robot_behavior: { enabled: true, initialRobots: 1, targetRobots: 1, maxRobots: 1 },
  });
  const ctx = { ...f.ctx, table };
  game.enter(table, f.session);
  hundredTableOwnerModule.enter(ctx, { vipTableMode: 0 });
  assert.equal(game.lobbyVipTableData(table), undefined);
  assert.equal(table.baccaratOwner, undefined);
  assert.equal(game.enterSnapshot(table, f.session).state, 1);
  assert.equal(game.placeBet(ctx, { params: [{ areaId: 1, total: 100 }] }), false);
  await game.onMessage(ctx, 6133, { bankerType: 1, amount: 10000, maxWinLoseAmount: 10000 });
  assert.equal(table.hundredBankers?.entries[0]?.uid, f.session.userId);
  game.tickRobots(ctx, Date.now(), () => 0);
  assert.equal(table.people, 2);
  assert.equal(f.debits(), 0);
  assert.equal(f.session.wallet, 1000000);
  assert.deepEqual(f.game.lobbyVipTableData(f.table), { dealer: 223, bg: 1 });
});
