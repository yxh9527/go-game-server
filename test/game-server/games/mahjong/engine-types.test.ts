import assert from "node:assert/strict";
import test from "node:test";
import { MahjongGame } from "../../../../game-server/src/games/mahjong/MahjongGame";
import type { MahjongIO } from "../../../../game-server/src/games/mahjong/types";
import { OP } from "../../../../game-server/src/games/mahjong/messages";
import * as engineModule from "../../../../game-server/src/games/mahjong/engine";

test("typed mahjong engines share the original response window across replacement and a winning reply keeps priority over a queued pung", async () => {
  const game = new MahjongGame(),
    table = game.createTable(700000, 28, {
      room_type: 28,
      play_mode: 4,
      ante: 10,
      carry_min: 2000,
      tax_percent: 0,
    });
  table.members = [1, 2, 3, 4].map((uid, pos) => ({ uid, pos, point: 10000 }));
  const io: MahjongIO = { env: "dev", broadcast() {}, forEachPlayer() {} };
  {
    const old = (engineModule) as typeof import("../../../../game-server/src/games/mahjong/engine");
    assert.equal(old.begin(io, table, 1000), true);
    const hand = table.hand!,
      [source, winner, pung] = hand.players,
      wall = hand.deck;
    hand.stage = "response";
    hand.actorUid = source.uid;
    hand.time = 7000;
    hand.deadline = 17000;
    hand.lastOut = { uid: source.uid, card: 1 };
    source.playCards = [1];
    winner.handCards = [0, 0, 0, 2, 2, 2, 3, 3, 3, 4, 4, 4, 1];
    hand.offers = {
      [winner.uid]: [{ type: OP.HU, card: 1 }, { type: OP.PASS }],
      [pung.uid]: [{ type: OP.PENG, card: 1 }, { type: OP.PASS }],
    };
    hand.responses = {};
    const offers = hand.offers,
      responses = hand.responses,
      tiles = pung.handCards.slice();
    assert.equal(old.action(io, table, pung.uid, { type: OP.PENG, card: 1 }, 7001), true);
    const reply = responses[pung.uid];
    assert.equal(table.hand, hand);
    const next = engineModule;
    assert.equal(next.action(io, table, pung.uid, { type: OP.PENG, card: 1 }, 7002), false);
    assert.equal(hand.offers, offers);
    assert.equal(hand.responses, responses);
    assert.equal(responses[pung.uid], reply);
    assert.equal(hand.deck, wall);
    assert.deepEqual(pung.handCards, tiles);
    assert.equal(next.action(io, table, winner.uid, { type: OP.HU, card: 1 }, 7003), true);
    assert.equal(table.hand, null);
    assert.deepEqual(
      pung.handCards,
      tiles,
      "the losing priority action never consumes concealed tiles",
    );
    const balances = table.members.map((member) => member.point);
    assert.equal(next.settle(io, table, 7004), false);
    assert.deepEqual(
      table.members.map((member) => member.point),
      balances,
    );
    assert.equal(
      balances.reduce((sum, point) => sum + point, 0) + (table.taxCollected || 0),
      40000,
    );
  }
});
