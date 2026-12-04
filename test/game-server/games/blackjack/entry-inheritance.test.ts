import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { BlackjackGameContext } from "../../../../game-server/src/games/blackjack/types.ts";
import { createWallet } from "../../../../game-server/src/wallet/index.ts";
import { SEND as COMMON_SEND } from "../../../../game-server/src/messages.ts";
import { SEND } from "../../../../game-server/src/games/blackjack/messages.ts";
import { historyFixture } from "../../../fixtures/hot-history.mts";

function fixture() {
  return historyFixture(
    ["games/blackjack/BlackjackGame.ts", "core/SeatGame.ts", "core/GameBase.ts"].map((file) =>
      fileURLToPath(new URL("../../../../game-server/src/" + file, import.meta.url)),
    ),
  );
}

test("typed blackjack inheritance preserves an ordinary hand and carry owner until original settlement cleanup", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = fixture(),
    wallet = createWallet({ mode: "local", local_balance: 0 });
  try {
    runtime.write(0);
    const old = (await runtime.load(
      "blackjack/BlackjackGame.ts",
      0,
    )) as typeof import("../../../../game-server/src/games/blackjack/BlackjackGame.ts");
    const game = new old.BlackjackGame(),
      table = game.createTable(700000, 31, { ante: 100, carry_min: 500 });
    const session = { userId: 42, agentId: 7, wallet: 100000 };
    const ctx: BlackjackGameContext & { wallet: typeof wallet } = {
      table,
      session,
      wallet,
      send() {},
      io: {
        wallet,
        broadcast() {},
        send() {},
        sendUser() {},
        forEachPlayer(visit) {
          visit(session);
        },
        sessionFor: () => session,
      },
    };
    game.onJoin(ctx);
    game.onSitDown(ctx);
    game.onMessage(ctx, COMMON_SEND.SEND_CARRY_SCORE, { carryIn: 50 });
    assert.equal(game.startRound(ctx), true);
    game.onMessage(ctx, SEND.BET, { betAmount: 100 });
    const hand = table.hand!,
      member = table.members[0],
      token = wallet.carryRecord(session)!.token;
    const rules = hand.rules,
      point = member.point;
    runtime.write(1);
    const next = (await runtime.load("blackjack/BlackjackGame.ts", 1)) as typeof old;
    const replacement = new next.BlackjackGame();
    assert.equal(replacement.roomInfo(table).bj21.ante, 100);
    assert.equal(table.hand, hand);
    assert.equal(hand.rules, rules);
    assert.equal(hand.players[0].member, member);
    assert.equal(wallet.carryRecord(session)!.token, token);
    assert.equal(member.point, point);
    replacement.onStandUp(ctx);
    assert.equal(member.standAfterRound, true);
    assert.equal(table.members[0], member);
    for (let i = 0; i < 80 && table.hand; i++) {
      now = table.hand.deadline;
      await replacement.playTick(ctx, now);
    }
    assert.equal(table.hand, null);
    assert.equal(table.members.includes(member), false);
    assert.equal(
      table.observers.some((person) => person.uid === 42),
      true,
    );
    assert.equal(wallet.carryRecord(session), null);
    assert.equal(session.wallet + (table.houseNetScore || 0), 100000);
  } finally {
    runtime.close();
  }
});

test("typed casino inheritance shares the original pending wager persistence across replacement without a second debit", async (t) => {
  const now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = fixture(),
    wallet = createWallet({ mode: "local", local_balance: 0 });
  let release!: () => void,
    writes = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    runtime.write(0);
    const old = (await runtime.load(
      "blackjack/BlackjackGame.ts",
      0,
    )) as typeof import("../../../../game-server/src/games/blackjack/BlackjackGame.ts");
    const game = new old.BlackjackGame(),
      table = game.createTable(700000, 31, { play_mode: 1, ante: 100, carry_min: 0 });
    const session = { userId: 42, agentId: 7, wallet: 20000 };
    const ctx: BlackjackGameContext & { wallet: typeof wallet } = {
      table,
      session,
      wallet,
      body: { position: 3 },
      send() {},
      io: {
        wallet,
        broadcast() {},
        send() {},
        sendUser() {},
        forEachPlayer(visit) {
          visit(session);
        },
        sessionFor: () => session,
      },
    };
    game.onJoin(ctx);
    game.onSitDown(ctx);
    await game.afterRound(ctx);
    assert.equal(game.startRound(ctx), true);
    game.onMessage(ctx, SEND.BET, {
      targetPos: 3,
      betAmount: 100,
      pairAmount: 0,
      notPairAmount: 0,
    });
    const member = table.members[0],
      hand = table.hand!,
      entry = table.casinoWalletDirty!.get(42)!;
    assert.equal(session.wallet, 19900);
    assert.equal(member.casinoWalletSession, session);
    wallet.persist = async () => {
      writes++;
      await gate;
    };
    const first = game.afterRound(ctx),
      task = table.casinoWalletTask;
    assert.ok(first);
    assert.ok(task);
    runtime.write(1);
    const next = (await runtime.load("blackjack/BlackjackGame.ts", 1)) as typeof old;
    const replacement = new next.BlackjackGame(),
      joined = replacement.afterRound(ctx);
    assert.equal(table.casinoWalletTask, task);
    assert.equal(table.casinoWalletDirty!.get(42), entry);
    assert.equal(table.hand, hand);
    assert.equal(hand.players[0].member, member);
    assert.equal(
      replacement.roomInfo(table).memberList.find((seat) => seat.uid === 42)!.displaySeat,
      3,
    );
    assert.equal(replacement.publicMember(member).point, 19900);
    assert.equal(session.wallet, 19900);
    assert.equal(writes, 1);
    release();
    await Promise.all([first, joined]);
    assert.equal(table.casinoWalletDirty!.size, 0);
    assert.equal(writes, 1);
    assert.equal(session.wallet, 19900);
    assert.equal(member.casinoWalletSession, session);
  } finally {
    release();
    runtime.close();
  }
});
