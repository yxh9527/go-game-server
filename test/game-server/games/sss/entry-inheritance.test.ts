import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { SssGameContext } from "../../../../game-server/src/games/sss/types.ts";
import { createWallet } from "../../../../game-server/src/wallet/index.ts";
import { SEND as COMMON_SEND } from "../../../../game-server/src/messages.ts";
import { SEND } from "../../../../game-server/src/games/sss/messages.ts";
import { historyFixture } from "../../../fixtures/hot-history.mts";

test("typed sss inheritance preserves submitted piles and carry owners until the original comparison animation ends", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = historyFixture(
    ["games/sss/SssGame.ts", "core/SeatGame.ts", "core/GameBase.ts"].map((file) =>
      fileURLToPath(new URL("../../../../game-server/src/" + file, import.meta.url)),
    ),
  );
  const wallet = createWallet({ mode: "local", local_balance: 0 });
  try {
    runtime.write(0);
    const old = (await runtime.load(
      "sss/SssGame.ts",
      0,
    )) as typeof import("../../../../game-server/src/games/sss/SssGame.ts");
    const game = new old.SssGame(),
      table = game.createTable(700000, 27, { ante: 10, carry_min: 1000 });
    const sessions = [
      { userId: 42, agentId: 7, wallet: 100000 },
      { userId: 43, agentId: 7, wallet: 100000 },
    ];
    const contexts = sessions.map((session) => {
      const ctx: SssGameContext & { wallet: typeof wallet } = {
        table,
        session,
        wallet,
        send() {},
        io: {
          broadcast() {},
          send() {},
          sendUser() {},
          forEachPlayer(visit) {
            sessions.forEach(visit);
          },
          sessionFor: (uid) => sessions.find((player) => player.userId === uid),
        },
      };
      game.onJoin(ctx);
      game.onMessage(ctx, COMMON_SEND.SEND_SITDOWN, {});
      game.onMessage(ctx, COMMON_SEND.SEND_CARRY_SCORE, { carryIn: 50 });
      return ctx;
    });
    game.startRound(contexts[0]);
    const hand = table.hand!,
      players = hand.players,
      rules = hand.rules,
      seats = [...table.members];
    const option = players[0].options[0];
    assert.equal(
      game.onMessage(contexts[0], SEND.ARRANGE, {
        front: option.front,
        middle: option.middle,
        back: option.back,
      }),
      true,
    );
    const front = players[0].front,
      result = players[0].result;
    const tokens = sessions.map((session) => wallet.carryRecord(session)!.token);
    runtime.write(1);
    const next = (await runtime.load("sss/SssGame.ts", 1)) as typeof old;
    const replacement = new next.SssGame();
    assert.equal(replacement.roomInfo(table).sss.ante, 10);
    assert.equal(table.hand, hand);
    assert.equal(hand.players, players);
    assert.equal(hand.rules, rules);
    assert.equal(players[0].front, front);
    assert.equal(players[0].result, result);
    replacement.onStandUp(contexts[0]);
    assert.equal(seats[0].standAfterRound, true);
    for (let i = 0; i < sessions.length; i++) {
      assert.equal(table.members[i], seats[i]);
      assert.equal(players[i].member, seats[i]);
      assert.equal(wallet.carryRecord(sessions[i])!.token, tokens[i]);
      assert.equal(sessions[i].wallet, 100000);
    }
    const remaining = players[1].options[0];
    assert.equal(
      replacement.onMessage(contexts[1], SEND.ARRANGE, {
        front: remaining.front,
        middle: remaining.middle,
        back: remaining.back,
      }),
      true,
    );
    now = hand.earliest;
    replacement.playTick(contexts[0], now);
    assert.equal(hand.settled, true);
    const balances = sessions.map((session) => session.wallet);
    await replacement.afterRound(contexts[0]);
    assert.equal(table.hand, hand, "settlement animations retain the original hand");
    assert.equal(table.members.includes(seats[0]), true);
    now = hand.deadline - 1;
    replacement.playTick(contexts[0], now);
    assert.equal(table.hand, hand);
    now++;
    replacement.playTick(contexts[0], now);
    assert.equal(table.hand, null);
    await replacement.afterRound(contexts[0]);
    assert.equal(table.members.includes(seats[0]), false);
    assert.equal(
      table.observers.some((person) => person.uid === 42),
      true,
    );
    assert.equal(wallet.carryRecord(sessions[0]), null);
    assert.deepEqual(
      sessions.map((session) => session.wallet),
      balances,
      "releasing a reservation does not credit again",
    );
    assert.equal(
      balances.reduce((sum, balance) => sum + balance, 0),
      200000,
    );
  } finally {
    runtime.close();
  }
});
