import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { SgayGameContext } from "../../../../game-server/src/games/sgay/types.ts";
import { createWallet } from "../../../../game-server/src/wallet/index.ts";
import { SEND as COMMON_SEND } from "../../../../game-server/src/messages.ts";
import { SEND } from "../../../../game-server/src/games/sgay/messages.ts";
import { historyFixture } from "../../../fixtures/hot-history.mts";

test("typed sgay inheritance retains original bets, public opening balances and deferred standing through replacement", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = historyFixture(
    ["games/sgay/SgayGame.ts", "core/SeatGame.ts", "core/GameBase.ts"].map((file) =>
      fileURLToPath(new URL("../../../../game-server/src/" + file, import.meta.url)),
    ),
  );
  const wallet = createWallet({ mode: "local", local_balance: 0 });
  try {
    runtime.write(0);
    const old = (await runtime.load(
      "sgay/SgayGame.ts",
      0,
    )) as typeof import("../../../../game-server/src/games/sgay/SgayGame.ts");
    const game = new old.SgayGame(),
      table = game.createTable(700000, 32, { ante: 500, carry_min: 5000, tax_percent: 0 });
    const sessions = [
      { userId: 42, agentId: 7, wallet: 100000 },
      { userId: 43, agentId: 7, wallet: 100000 },
    ];
    const contexts = sessions.map((session) => {
      const ctx: SgayGameContext & { wallet: typeof wallet } = {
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
    assert.equal(game.startRound(contexts[0]), true);
    const hand = table.hand!,
      players = hand.players,
      rules = hand.rules,
      seats = [...table.members];
    now = hand.deadline;
    game.playTick(contexts[0], now);
    assert.equal(hand.stage, "bet");
    for (const ctx of contexts)
      assert.equal(game.onMessage(ctx, SEND.ACTION, { operation: 1, operationData: 1 }), true);
    assert.equal(hand.pot, 1000);
    const point = seats[0].point,
      balances = sessions.map((session) => session.wallet);
    const tokens = sessions.map((session) => wallet.carryRecord(session)!.token);
    runtime.write(1);
    const next = (await runtime.load("sgay/SgayGame.ts", 1)) as typeof old;
    const replacement = new next.SgayGame(),
      info = replacement.roomInfo(table);
    assert.equal(info.sgya.ante, 500);
    assert.equal(info.memberList.find((member) => member.uid === 42)!.point, 5000);
    assert.equal(
      seats[0].point,
      point,
      "opening balance projection must not mutate resident chips",
    );
    assert.equal(table.hand, hand);
    assert.equal(hand.players, players);
    assert.equal(hand.rules, rules);
    replacement.onStandUp(contexts[0]);
    assert.equal(seats[0].standAfterRound, true);
    assert.equal(table.members.length, 2);
    for (let i = 0; i < sessions.length; i++) {
      assert.equal(table.members[i], seats[i]);
      assert.equal(players[i].member, seats[i]);
      assert.equal(wallet.carryRecord(sessions[i])!.token, tokens[i]);
      assert.equal(sessions[i].wallet, balances[i]);
    }
    replacement.playTick(contexts[0], now);
    assert.equal(hand.stage, "show");
    for (let i = 0; i < contexts.length; i++)
      assert.equal(
        replacement.onMessage(contexts[i], SEND.SHOW, { isShow: true, card: players[i].hole[2] }),
        true,
      );
    now = hand.earliest!;
    replacement.playTick(contexts[0], now);
    assert.equal(table.hand, null);
    await replacement.afterRound(contexts[0]);
    assert.equal(table.members.includes(seats[0]), false);
    assert.equal(
      table.observers.some((person) => person.uid === 42),
      true,
    );
    assert.equal(wallet.carryRecord(sessions[0]), null);
    assert.equal(
      sessions.reduce((sum, session) => sum + session.wallet, 0),
      200000,
    );
  } finally {
    runtime.close();
  }
});
