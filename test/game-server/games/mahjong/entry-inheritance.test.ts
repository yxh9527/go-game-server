import assert from "node:assert/strict";
import test from "node:test";
import type { MahjongGameContext } from "../../../../game-server/src/games/mahjong/entry-types";
import { createWallet } from "../../../../game-server/src/wallet/index";
import { SEND } from "../../../../game-server/src/messages";
import * as MahjongGameModule from "../../../../game-server/src/games/mahjong/MahjongGame";

for (const [roomType, playMode] of [
  [26, 1],
  [28, 2],
  [30, 1],
]) {
  test(
    roomType +
      ": typed mahjong entry preserves the wall, players, clock and carry owners across replacement",
    async (t) => {
      let now = 1800000000000;
      t.mock.method(Date, "now", () => now);
      const wallet = createWallet({ mode: "local", local_balance: 0 });
      {
        const old = (MahjongGameModule) as typeof import("../../../../game-server/src/games/mahjong/MahjongGame");
        const game = new old.MahjongGame(),
          table = game.createTable(700000, roomType, {
            room_type: roomType,
            play_mode: playMode,
            ante: 10,
            carry_min: 2000,
            tax_percent: 0,
          });
        const sessions = [
          { userId: 42, agentId: 7, wallet: 100000 },
          { userId: 43, agentId: 7, wallet: 100000 },
        ];
        const contexts = sessions.map((session) => {
          const ctx: MahjongGameContext & { wallet: typeof wallet } = {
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
          game.onMessage(ctx, SEND.SEND_SITDOWN, {});
          game.onMessage(ctx, SEND.SEND_CARRY_SCORE, { carryIn: 50 });
          return ctx;
        });
        assert.equal(game.startRound(contexts[0]), true);
        const hand = table.hand!,
          wall = hand.deck,
          players = hand.players,
          rules = hand.rules,
          deadline = hand.deadline;
        const seats = [...table.members],
          tokens = sessions.map((session) => wallet.carryRecord(session)!.token);
        const balances = sessions.map((session) => session.wallet);
        const next = MahjongGameModule;
        const replacement = new next.MahjongGame(),
          info = replacement.roomInfo(table);
        assert.equal(info[rules.family]!.diFen, 10);
        assert.equal(table.hand, hand);
        assert.equal(hand.deck, wall);
        assert.equal(hand.players, players);
        assert.equal(hand.rules, rules);
        assert.equal(hand.deadline, deadline);
        replacement.onStandUp(contexts[0]);
        assert.equal(seats[0].standAfterRound, true);
        replacement.onPlayingSnapshot(contexts[0]);
        for (let i = 0; i < sessions.length; i++) {
          assert.equal(table.members[i], seats[i]);
          assert.equal(players.find((player) => player.uid === seats[i].uid)!.member, seats[i]);
          assert.equal(wallet.carryRecord(sessions[i])!.token, tokens[i]);
          assert.equal(sessions[i].wallet, balances[i]);
        }
        assert.equal(hand.deadline, deadline);
        // Complete the original hand through the entry's real engine hook.
        for (let turns = 0; table.hand && turns < 2500; turns++) {
          now += 1000;
          await replacement.tick(contexts[0]);
        }
        assert.equal(table.hand, null);
        await replacement.afterRound(contexts[0]);
        assert.equal(table.members.includes(seats[0]), false);
        assert.equal(
          table.observers.some((person) => person.uid === 42),
          true,
        );
        assert.equal(wallet.carryRecord(sessions[0]), null);
        assert.equal(
          sessions.reduce((sum, session) => sum + session.wallet, 0) + (table.taxCollected || 0),
          200000,
        );
      }
    },
  );
}
