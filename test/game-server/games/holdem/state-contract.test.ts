import assert from "node:assert/strict";
import test from "node:test";
import {
  beginHand,
  createTexasTable,
  onTexasAction,
  onHandCardReq,
} from "../../../../game-server/src/games/holdem/engine.ts";
import type {
  HoldemSeat,
  HoldemIO,
  HoldemPlayer,
} from "../../../../game-server/src/games/holdem/types.ts";
import { OP } from "../../../../game-server/src/games/holdem/op.ts";
import { PUSH } from "../../../../game-server/src/messages.ts";

test("typed round initialization retains original seat references and rejects invalid wager data before mutation", () => {
  const table = createTexasTable(700000, 19, { small_blind: 10, big_blind: 20, initial_bet: 0 });
  const seats: HoldemSeat[] = [
    { uid: 42, pos: 0, point: 1000 },
    { uid: 43, pos: 1, point: 1000 },
  ];
  table.members.push(...seats);
  const privateMessages: { uid: number; id: number; payload: unknown }[] = [],
    broadcasts: number[] = [];
  const io: HoldemIO = {
    env: "dev",
    broadcast(id) {
      broadcasts.push(id);
    },
    send() {},
    forEachPlayer() {},
    sendUser(uid, id, payload) {
      privateMessages.push({ uid, id, payload });
    },
  };
  const stats = table.roomFeatures,
    createdAt = table.createdAt;
  beginHand(io, table);
  const hand = table.hand!;
  assert.ok(hand.acted instanceof Set);
  assert.equal(
    hand.participants!.find((player) => player.uid === 42),
    seats[0],
  );
  assert.equal(
    hand.statsPlayers!.find((player) => player.uid === 43),
    seats[1],
  );
  assert.equal(table.roomFeatures, stats);
  const actor = table.members.find((player) => player.uid === hand.actorUid)! as HoldemPlayer;
  const before = {
    point: actor.point,
    streetBet: actor.streetBet,
    pot: hand.pot,
    events: hand.replayEvents.length,
  };
  onTexasAction(
    io,
    table,
    { userId: actor.uid },
    { uid: actor.uid, operation: OP.ADD, operationData: { amount: 50 } },
  );
  assert.deepEqual(
    {
      point: actor.point,
      streetBet: actor.streetBet,
      pot: hand.pot,
      events: hand.replayEvents.length,
    },
    before,
  );
  assert.ok(
    privateMessages.some(
      (message) => message.uid === actor.uid && message.id === PUSH.DZPK_OPERATION_PUSH,
    ),
  );
  assert.ok(!broadcasts.includes(PUSH.DZPK_OPERATION_PUSH));
  let holes: unknown;
  onHandCardReq(
    (_id, payload) => {
      holes = payload;
    },
    table,
    { userId: actor.uid },
  );
  assert.deepEqual((holes as { handCard: number[] }).handCard, actor.hole);
  onTexasAction(io, table, { userId: actor.uid }, { uid: actor.uid, operation: OP.ABANDON });
  assert.equal(table.hand, null);
  assert.equal(table.members[0], seats[0]);
  assert.equal(table.members[1], seats[1]);
  assert.equal(
    seats.reduce((total, seat) => total + seat.point, 0),
    2000,
  );
  assert.equal(table.roomFeatures, stats);
  assert.equal(stats!.totalHands, 1);
  assert.equal(table.createdAt, createdAt);
});
