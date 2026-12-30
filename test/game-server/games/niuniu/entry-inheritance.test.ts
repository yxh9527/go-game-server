import assert from "node:assert/strict";
import test from "node:test";
import type { NiuniuGameContext } from "../../../../game-server/src/games/niuniu/types";
import { createWallet } from "../../../../game-server/src/wallet/index";
import { SEND as COMMON_SEND } from "../../../../game-server/src/messages";
import { SEND } from "../../../../game-server/src/games/niuniu/messages";
import * as NiuniuGameModule from "../../../../game-server/src/games/niuniu/NiuniuGame";

test("typed niuniu inheritance retains banker liability and original carry owners through replacement and settlement", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const wallet = createWallet({ mode: "local", local_balance: 0 });
  {
    const old = (NiuniuGameModule) as typeof import("../../../../game-server/src/games/niuniu/NiuniuGame");
    const game = new old.NiuniuGame(),
      table = game.createTable(700000, 24, { ante: 10, carry_min: 1000 });
    const sessions = [
      { userId: 42, agentId: 7, name: "banker", wallet: 100000 },
      { userId: 43, agentId: 7, name: "player", wallet: 100000 },
    ];
    const contexts = sessions.map((session) => {
      const ctx: NiuniuGameContext & { wallet: typeof wallet } = {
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
    assert.equal(game.onMessage(contexts[0], SEND.GRAB, { count: 2 }), true);
    assert.equal(game.onMessage(contexts[1], SEND.GRAB, { count: 0 }), true);
    now += 1200;
    game.playTick(contexts[0], now);
    assert.equal(hand.bankerUid, 42);
    now = hand.deadline;
    game.playTick(contexts[0], now);
    assert.equal(hand.stage, "bet");
    assert.equal(
      game.onMessage(contexts[1], SEND.BET, { multiple: rules.bettingMultiples[0] }),
      true,
    );
    const balances = sessions.map((session) => session.wallet),
      tokens = sessions.map((session) => wallet.carryRecord(session)!.token);
    const next = NiuniuGameModule;
    const replacement = new next.NiuniuGame();
    assert.equal(replacement.roomInfo(table).qznn.ante, 10);
    assert.equal(table.hand, hand);
    assert.equal(hand.players, players);
    assert.equal(hand.rules, rules);
    replacement.onMessage(contexts[0], COMMON_SEND.SEND_STANDUP, {});
    assert.equal(seats[0].standAfterRound, true);
    assert.equal(table.members.length, 2);
    for (let i = 0; i < sessions.length; i++) {
      assert.equal(table.members[i], seats[i]);
      assert.equal(players[i].member, seats[i]);
      assert.equal(sessions[i].wallet, balances[i]);
      assert.equal(wallet.carryRecord(sessions[i])!.token, tokens[i]);
    }
    now = hand.earliest;
    replacement.playTick(contexts[0], now);
    assert.equal(hand.stage, "show");
    for (const ctx of contexts) assert.equal(replacement.onMessage(ctx, SEND.SHOW, {}), true);
    now = hand.earliest;
    replacement.playTick(contexts[0], now);
    assert.equal(table.hand, null);
    await replacement.afterRound(contexts[0]);
    assert.equal(table.members.includes(seats[0]), false);
    assert.equal(
      table.observers.some((person) => person.uid === 42),
      true,
    );
    assert.equal(wallet.carryRecord(sessions[0]), null);
    assert.equal(wallet.carryRecord(sessions[1])!.token, tokens[1]);
    assert.equal(
      sessions.reduce((sum, session) => sum + session.wallet, 0) + (table.taxCollected || 0),
      200000,
    );
  }
});
