import type { HoldemRobotTable } from "../../../../game-server/src/games/holdem/types";
import assert from "node:assert/strict";
import test from "node:test";
import {
  assessHand,
  botChoose,
  ensureBots,
  scheduleTurn,
  tickBot,
} from "../../../../game-server/src/games/holdem/robot";
import {
  beginHand,
  createTexasTable,
  onTexasAction,
  tickPlaying,
} from "../../../../game-server/src/games/holdem/engine";
import { OP } from "../../../../game-server/src/games/holdem/op";
import { PUSH } from "../../../../game-server/src/messages";

function fixture({
  hole = [0, 13],
  board = [],
  bet = 20,
  stack = 2000,
  pot = 200,
}: Record<string, any> = {}) {
  const actor = {
    uid: 90000001,
    pos: 0,
    bot: true,
    hole,
    point: stack,
    streetBet: 0,
    totalBet: 20,
  };
  const rival = { uid: 2, pos: 1, point: 2000, streetBet: bet, totalBet: pot - 20 };
  const table: HoldemRobotTable = {
    bigBlind: 20,
    members: [actor, rival],
    hand: {
      board,
      street: board.length === 0 ? "BET_PERFLOP" : "BET_FLOP",
      currentBet: bet,
      minRaise: 20,
      pot,
      deadline: 12000,
      acted: new Set(),
      actorUid: actor.uid,
    },
  };
  return { table, actor, rival };
}

function seeded(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function ioFor(messages = []) {
  return {
    send() {},
    forEachPlayer() {},
    broadcast(msgid, payload) {
      messages.push({ msgid, payload });
    },
  };
}

test("vacating bot (standAfterRound) folds or checks immediately", () => {
  const facingBet = fixture({ bet: 40, pot: 80, stack: 2000 });
  (facingBet.actor as { standAfterRound?: boolean }).standAfterRound = true;
  assert.equal(botChoose(facingBet.table, facingBet.actor, () => 0).operation, OP.ABANDON);
  const checked = fixture({ bet: 0, pot: 40, stack: 2000 });
  checked.actor.streetBet = 0;
  checked.table.hand!.currentBet = 0;
  (checked.actor as { standAfterRound?: boolean }).standAfterRound = true;
  assert.equal(botChoose(checked.table, checked.actor, () => 0).operation, OP.PASS);
  const calls: unknown[][] = [];
  checked.table.hand!.botActAt = Date.now() + 60_000;
  tickBot(checked.table, checked.actor as never, Date.now(), (...args) => calls.push(args));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]![1], OP.PASS);
});

test("strong holes and made hands do not fold at a fixed eight-blind threshold", () => {
  for (const cards of [
    { hole: [0, 13], board: [] },
    { hole: [0, 13], board: [26, 12, 24] },
    { hole: [0, 12], board: [9, 10, 11, 27, 41] },
  ]) {
    const { table, actor } = fixture({ ...cards, bet: 200, pot: 300 });
    assert.notEqual(botChoose(table, actor, () => 0.9).operation, OP.ABANDON);
  }
});

test("weak cards can fold even when the call would use the whole stack", () => {
  const { table, actor } = fixture({
    hole: [1, 19],
    board: [0, 25, 37, 49, 7],
    bet: 300,
    stack: 300,
    pot: 400,
  });
  assert.equal(botChoose(table, actor, () => 0.9).operation, OP.ABANDON);
});

test("free checks never turn into a fold, and missing holes fail safely", () => {
  const { table, actor } = fixture({ hole: [1, 19], board: [0, 25, 37, 49, 7], bet: 0 });
  for (const roll of [0, 0.2, 0.5, 0.99])
    assert.notEqual(botChoose(table, actor, () => roll).operation, OP.ABANDON);
  actor.hole = [];
  assert.deepEqual(botChoose(table, actor), { operation: OP.PASS, operationData: 0 });
});

test("flush draw continues at a cheap price but can fold to an expensive call", () => {
  const cheap = fixture({ hole: [0, 11], board: [2, 8, 25], bet: 20, stack: 250, pot: 220 });
  assert.notEqual(botChoose(cheap.table, cheap.actor, () => 0.9).operation, OP.ABANDON);
  const expensive = fixture({ hole: [0, 11], board: [2, 8, 25], bet: 200, stack: 250, pot: 240 });
  assert.equal(botChoose(expensive.table, expensive.actor, () => 0.9).operation, OP.ABANDON);
});

test("robot reads human holes but never another bot's holes or the future deck", () => {
  const { table, actor, rival } = fixture({
    hole: [0, 12],
    board: [9, 10, 11],
    bet: 200,
    pot: 300,
  });
  const forbidden = {
    get() {
      throw new Error("private cards accessed");
    },
  };
  Object.defineProperty(table.hand, "deck", forbidden);
  Object.defineProperty(table.hand, "deckPos", forbidden);
  (rival as any).bot = true;
  Object.defineProperty(rival, "hole", forbidden);
  assert.notEqual(botChoose(table, actor, () => 0.9).operation, OP.ABANDON);
});

test("hand assessment distinguishes own pairs, board pairs and real draws", () => {
  assert.equal(assessHand([0, 12], [13, 20, 42]).quality, "top-pair");
  assert.equal(assessHand([0, 13], [12, 20, 42]).quality, "overpair");
  assert.equal(assessHand([1, 14], [12, 20, 42]).quality, "weak-pair");
  assert.equal(assessHand([0, 12], [7, 20, 42]).quality, "air");
  assert.equal(assessHand([0, 11], [2, 8, 25]).flushDraw, true);
  assert.equal(assessHand([7, 21], [9, 36, 1]).drawOuts, 8);
  assert.equal(assessHand([0, 16], [1, 28, 47]).drawOuts, 4);
  assert.equal(assessHand([0, 11], [2, 8, 25, 31, 45]).drawOuts, 0);
  assert.equal(assessHand([13, 26], [1, 4, 7, 11]).dangerous, true);
});

test("the same river hand folds to a better human hand and value bets a worse one", () => {
  const { table, actor, rival } = fixture({
    hole: [0, 12],
    board: [13, 20, 42, 34, 48],
    bet: 200,
    pot: 300,
  });
  Object.defineProperty(table.hand, "deck", {
    get() {
      throw new Error("future deck accessed");
    },
  });
  (rival as any).hole = [7, 33]; // Set of eights beats top pair.
  assert.equal(botChoose(table, actor, () => 0.1).operation, OP.ABANDON);
  (rival as any).hole = [24, 38]; // KQ loses to top pair; same hand object must invalidate the cache.
  assert.equal(botChoose(table, actor, () => 0.1).operation, OP.ADD);
  assert.equal(botChoose(table, actor, () => 0.99).operation, OP.FOLLOW);
});

test("known human holes affect preflop decisions and missing holes use unknown holdings", () => {
  const { table, actor, rival } = fixture({ hole: [12, 25], bet: 1500, stack: 2000, pot: 1600 });
  (rival as any).hole = [0, 13]; // KK versus AA.
  assert.equal(botChoose(table, actor, () => 0.9).operation, OP.ABANDON);
  (rival as any).hole = [11, 24]; // KK versus QQ.
  assert.notEqual(botChoose(table, actor, () => 0.9).operation, OP.ABANDON);
  (rival as any).hole = [-1, -1];
  assert.doesNotThrow(() => botChoose(table, actor, () => 0.9));
});

test("known split pots are called without a risk discount and never value raised", () => {
  const { table, actor, rival } = fixture({
    hole: [13, 25],
    board: [0, 22, 33, 42, 27],
    bet: 2000,
    stack: 2000,
    pot: 2100,
  });
  (rival as any).hole = [26, 38]; // Both players have aces and kings with the same kicker.
  assert.equal(botChoose(table, actor, () => 0).operation, OP.ALL_IN);
  actor.point = 4000;
  assert.equal(botChoose(table, actor, () => 0).operation, OP.FOLLOW);
});

test("folded, newly seated and bot holes are excluded from human hand knowledge", () => {
  const { table, actor, rival } = fixture({ hole: [0, 12], board: [13, 20, 42, 34, 48], bet: 200 });
  (rival as any).hole = [24, 38];
  const forbidden = {
    get() {
      throw new Error("excluded holes accessed");
    },
  };
  const folded = { uid: 3, pos: 2, folded: true, totalBet: 100 };
  const joined = { uid: 4, pos: 3, totalBet: 0, streetBet: 0, point: 2000 };
  Object.defineProperty(folded, "hole", forbidden);
  Object.defineProperty(joined, "hole", forbidden);
  table.hand.participants = [actor, rival, folded];
  table.members.push(folded, joined);
  assert.equal(botChoose(table, actor, () => 0.99).operation, OP.FOLLOW);
  // A human's fold must remove its formerly winning cards from the estimate.
  const stronger: {
    uid: number;
    pos: number;
    totalBet: number;
    streetBet: number;
    point: number;
    hole: number[];
    [key: string]: any;
  } = { uid: 5, pos: 4, totalBet: 200, streetBet: 200, point: 2000, hole: [7, 33] };
  table.hand.participants.push(stronger);
  assert.equal(botChoose(table, actor, () => 0.99).operation, OP.ABANDON);
  stronger.folded = true;
  assert.equal(botChoose(table, actor, () => 0.99).operation, OP.FOLLOW);
});

test("value bets use normal action units and the shared engine applies that target", () => {
  const table = createTexasTable(770001, 19, { small_blind: 10, big_blind: 20, carry_min: 500 });
  ensureBots(table, 2);
  const io = ioFor();
  beginHand(io, table);
  const actor = table.members.find((member) => member.uid === table.hand.actorUid);
  actor.hole = [0, 13];
  const before = { point: actor.point, bet: actor.streetBet, pot: table.hand.pot };
  const choice = botChoose(table, actor, () => 0.1);
  assert.equal(choice.operation, OP.ADD);
  const target = Math.round(choice.operationData * 100);
  assert.ok(target >= table.hand.currentBet + table.hand.minRaise);
  onTexasAction(io, table, { userId: actor.uid }, { uid: actor.uid, ...choice });
  assert.equal(actor.streetBet, target);
  assert.equal(actor.point, before.point - (target - before.bet));
  assert.equal(table.hand.pot, before.pot + target - before.bet);
});

test("strong hands sometimes bet and sometimes check; sizing stays legal", () => {
  const { table, actor } = fixture({ hole: [0, 12], board: [9, 10, 11, 27, 41], bet: 0 });
  const bet = botChoose(table, actor, () => 0.1);
  assert.equal(bet.operation, OP.BET);
  assert.ok(bet.operationData * 100 >= table.hand.minRaise);
  assert.ok(bet.operationData * 100 <= actor.point);
  assert.equal(botChoose(table, actor, () => 0.99).operation, OP.PASS);
});

test("robots do not raise against all-in rivals or count empty seats as opponents", () => {
  const { table, actor, rival } = fixture({
    hole: [0, 12],
    board: [9, 10, 11, 27, 41],
    bet: 200,
    pot: 300,
  });
  (rival as any).allIn = true;
  rival.point = 0;
  table.members.push({ uid: 3, point: 2000, totalBet: 0, streetBet: 0 });
  assert.equal(botChoose(table, actor, () => 0).operation, OP.FOLLOW);
});

test("robot thinking time varies and is bounded by the action deadline", () => {
  const { table, actor } = fixture();
  scheduleTurn(table, actor, 1000, () => 0);
  const first = table.hand.botActAt;
  scheduleTurn(table, actor, 1000, () => 0.9);
  assert.ok(table.hand.botActAt > first);
  assert.ok(table.hand.botActAt < table.hand.deadline);
  table.hand.deadline = 1200;
  scheduleTurn(table, actor, 1000, () => 0.9);
  assert.ok(table.hand.botActAt <= 1100);
  const calls = [];
  assert.equal(
    tickBot(table, actor, 1000, (...args) => calls.push(args)),
    true,
  );
  assert.equal(calls.length, 0);
  tickBot(
    table,
    actor,
    1100,
    (...args) => calls.push(args),
    () => 0.9,
  );
  assert.equal(calls.length, 1);
  actor.bot = false;
  assert.equal(
    tickBot(table, actor, 1200, (...args) => calls.push(args)),
    false,
  );
  assert.equal(calls.length, 1);
});

test("filling robot vacancies preserves unique ids, seats and human members", () => {
  const table: HoldemRobotTable = { bigBlind: 20, carryMin: 500, members: [] };
  ensureBots(table, 4);
  const names = table.members.map((p) => String(p.name));
  assert.equal(new Set(names).size, 4);
  assert.ok(names.every((name) => name.length >= 2 && !/^bot/i.test(name)));
  const removed = table.members.splice(1, 1)[0];
  table.members.push({ uid: 42, pos: 6, point: 0 });
  ensureBots(table);
  assert.equal(table.members.length, 5);
  assert.equal(new Set<any>(table.members.map((member) => member.uid)).size, 5);
  assert.equal(new Set<any>(table.members.map((member) => member.pos)).size, 5);
  assert.ok(table.members.some((member) => member.uid === removed.uid));
  assert.equal(table.members.find((member) => member.uid === 42).point, 0);
});

test("seeded robot tables reach later streets, settle and conserve chips", (t) => {
  t.mock.method(Math, "random", seeded(20261023));
  const reached = { BET_FLOP: 0, BET_TURN: 0, BET_RIVER: 0 };
  const operations = new Set();
  for (let hand = 0; hand < 80; hand += 1) {
    const table = createTexasTable(780000 + hand, 19, {
      small_blind: 10,
      big_blind: 20,
      carry_min: 500,
    });
    ensureBots(table, 3 + (hand % 4));
    const initialChips = table.members.reduce((sum, member) => sum + member.point, 0);
    const messages = [];
    const io = ioFor(messages);
    beginHand(io, table);
    let turns = 0;
    const streets = new Set();
    while (table.phase === "playing" && turns++ < 200) {
      streets.add(table.hand.street);
      tickPlaying(io, table, Number.MAX_SAFE_INTEGER);
    }
    assert.ok(turns < 200, "each hand must finish without a stuck actor");
    assert.equal(
      table.members.reduce((sum, member) => sum + member.point, 0) + (table.taxCollected || 0),
      initialChips,
    );
    assert.ok(table.members.every((member) => Number.isFinite(member.point) && member.point >= 0));
    const result = messages.find((message) => message.msgid === PUSH.DZPK_INNING_RESULT_PUSH);
    assert.ok(result, "normal settlement must be sent");
    assert.equal(
      result.payload.reduce((sum, player) => sum + player.score + player.tax, 0),
      0,
    );
    assert.equal(table.history.length, 1);
    for (const street of Object.keys(reached)) if (streets.has(street)) reached[street] += 1;
    for (const message of messages)
      if (message.msgid === PUSH.DZPK_ACTION_BET_PUSH) {
        operations.add(message.payload.operation);
        for (const field of ["point", "currentBetScore", "totalBetScore", "pot"]) {
          if (message.payload[field] != null)
            assert.ok(Number.isFinite(message.payload[field]), field);
        }
      }
  }
  assert.ok(reached.BET_FLOP >= 30, "hands must not routinely end before the flop");
  assert.ok(reached.BET_TURN >= 15, "robots must continue beyond the second betting round");
  assert.ok(reached.BET_RIVER >= 8, "a meaningful sample must play the river");
  for (const op of [OP.ABANDON, OP.FOLLOW, OP.PASS, OP.ADD, OP.BET]) assert.ok(operations.has(op));
  t.diagnostic(
    JSON.stringify({
      hands: 80,
      reached,
      operations: [...operations].sort((a, b) => Number(a) - Number(b)),
    }),
  );
});

test("mixed human and robot hands settle through shared actions and conserve chips", (t) => {
  t.mock.method(Math, "random", seeded(20261106));
  for (let index = 0; index < 24; index += 1) {
    const table = createTexasTable(790000 + index, 19, {
      small_blind: 10,
      big_blind: 20,
      carry_min: 500,
    });
    ensureBots(table, 2 + (index % 6));
    table.members[0].bot = false;
    if (index % 2 && table.members.length > 2) table.members[1].bot = false;
    const initial = table.members.reduce((sum, member) => sum + member.point, 0);
    const messages = [];
    const io = ioFor(messages);
    beginHand(io, table);
    let turns = 0;
    while (table.phase === "playing" && turns++ < 200) {
      if (table.hand.street === "BET_TURN" && table.hand.insurance?.offers.size) {
        tickPlaying(io, table, table.hand.deadline);
        continue;
      }
      const actor = table.members.find((member) => member.uid === table.hand.actorUid);
      assert.ok(actor);
      if (actor.bot) tickPlaying(io, table, Number.MAX_SAFE_INTEGER);
      else
        onTexasAction(
          io,
          table,
          { userId: actor.uid },
          {
            uid: actor.uid,
            operation: table.hand.currentBet > actor.streetBet ? OP.FOLLOW : OP.PASS,
          },
        );
    }
    assert.ok(turns < 200, "mixed hand must settle without a stuck action");
    assert.equal(
      table.members.reduce((sum, member) => sum + member.point, 0) + (table.taxCollected || 0),
      initial,
    );
    assert.ok(table.members.every((member) => Number.isFinite(member.point) && member.point >= 0));
    const result = messages.find((message) => message.msgid === PUSH.DZPK_INNING_RESULT_PUSH);
    assert.ok(result);
    assert.equal(
      result.payload.reduce((sum, player) => sum + player.score + player.tax, 0),
      0,
    );
    assert.equal(table.history.length, 1);
  }
});
