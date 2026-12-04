import assert from "node:assert/strict";
import test from "node:test";
import type { HoldemGameContext } from "../../../../game-server/src/games/holdem/entry-types";
import { createWallet } from "../../../../game-server/src/wallet/index";
import { SEND } from "../../../../game-server/src/messages";
import * as HoldemGameModule from "../../../../game-server/src/games/holdem/HoldemGame";

test("typed holdem inheritance retains the existing seats, carry reservations and concrete room response after replacement", async () => {
  const wallet = createWallet({ mode: "local", local_balance: 0 });
  {
    const old = (HoldemGameModule) as typeof import("../../../../game-server/src/games/holdem/HoldemGame");
    const game = new old.HoldemGame();
    const row = { small_blind: 10, big_blind: 20, carry_min: 500 };
    const table = game.createTable(700000, 19, row),
      stats = table.roomFeatures;
    assert.equal(table.cfg, row);
    assert.equal(table.history, undefined, "room creation does not manufacture a stored history");
    const sessions = [
      { userId: 42, agentId: 7, name: "a", wallet: 10000 },
      { userId: 43, agentId: 7, name: "b", wallet: 10000 },
    ];
    const contexts = sessions.map((session) => {
      const ctx: HoldemGameContext & { wallet: typeof wallet } = {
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
        },
      };
      game.onJoin(ctx);
      assert.equal(game.onMessage(ctx, SEND.SEND_SITDOWN, {}), true);
      assert.equal(game.onMessage(ctx, SEND.SEND_CARRY_SCORE, { carryIn: 5 }), true);
      return ctx;
    });
    const seats = [...table.members],
      tokens = sessions.map((session) => wallet.carryRecord(session)!.token);
    assert.equal(table.phase, "starting");
    const next = HoldemGameModule;
    const replacement = new next.HoldemGame();
    const info = replacement.roomInfo(table);
    assert.equal(info.dzpk.bigBlind, 20);
    assert.equal(info.memberList.filter((member) => member.uid !== undefined).length, 2);
    assert.equal(table.roomFeatures, stats);
    for (let i = 0; i < sessions.length; i++) {
      assert.equal(table.members[i], seats[i]);
      assert.equal(wallet.carryRecord(sessions[i])!.token, tokens[i]);
      assert.equal(wallet.carryRecord(sessions[i])!.amount, 500);
      assert.equal(sessions[i].wallet, 10000);
      assert.equal(replacement.canExitRoom(table, sessions[i]), false);
      replacement.onLoginRoom(contexts[i]);
    }
    assert.equal(table.hand, null);
    assert.equal(table.history, undefined);
  }
});
