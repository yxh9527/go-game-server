import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MahjongGame } from "../../../../game-server/src/games/mahjong/MahjongGame.ts";
import * as engine from "../../../../game-server/src/games/mahjong/engine.ts";
import { roomRules } from "../../../../game-server/src/games/mahjong/config.ts";
import type {
  MahjongRobotInput,
  MahjongRobotPlayerView,
  MahjongRobotTableView,
} from "../../../../game-server/src/games/mahjong/engine-types.ts";
import { historyFixture } from "../../../fixtures/hot-history.mts";

test("replacement mahjong strategies retain decision inputs and never read another bot or the undealt wall", async () => {
  const runtime = historyFixture([
    fileURLToPath(new URL("../../../../game-server/src/games/mahjong/robot.ts", import.meta.url)),
  ]);
  const actor: MahjongRobotPlayerView = { uid: 1, bot: true, groupCards: [] };
  const bot: MahjongRobotPlayerView = { uid: 3, bot: true };
  const human: MahjongRobotPlayerView = {
    uid: 2,
    handCards: [0, 0, 0, 1, 2, 3, 9, 10, 11, 18, 19, 20, 4],
    groupCards: [],
    queType: 0,
  };
  const table: MahjongRobotTableView = {
    hand: { rules: roomRules({ room_type: 28, play_mode: 2 }), players: [actor, human, bot] },
  };
  Object.defineProperty(bot, "handCards", {
    get() {
      assert.fail("other bot tiles read");
    },
  });
  Object.defineProperty(bot, "groupCards", {
    get() {
      assert.fail("other bot groups read");
    },
  });
  Object.defineProperty(table.hand!, "deck", {
    get() {
      assert.fail("undealt wall read");
    },
  });
  const cards = [4, 8, 9, 10, 11, 12, 13, 14, 18, 19, 20, 21, 22, 23],
    before = cards.slice();
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../../game-server/src/games/mahjong/robot.ts");
    const context = old.decisionContext(table, actor);
    const input: MahjongRobotInput = {
      cards,
      family: "csmj",
      context,
      options: [{ type: 2 }, { type: 5, card: 4 }],
    };
    const first = old.chooseAction(input, () => 0);
    assert.deepEqual(first, { type: 2, card: 8 });
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    assert.deepEqual(
      next.chooseAction(input, () => 0),
      first,
    );
    assert.deepEqual(cards, before);
    assert.deepEqual(context.opponents[0].cards, human.handCards);
    assert.notEqual(context.opponents[0].cards, human.handCards);
    assert.equal(context.groups, actor.groupCards);
    assert.equal(next.shapeValue(cards, "csmj"), old.shapeValue(cards, "csmj"));
    const copy = context.opponents[0].cards.slice();
    next.danger(4, context);
    assert.deepEqual(context.opponents[0].cards, copy);
  } finally {
    runtime.close();
  }
});

test("replacement development history keeps saved snapshots and original TTL without duplicate records or broader viewer access", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = historyFixture([
    fileURLToPath(new URL("../../../../cache/game-server/mahjong-history.ts", import.meta.url)),
  ]);
  const game = new MahjongGame(),
    table = game.createTable(700000, 26, {
      room_type: 26,
      play_mode: 1,
      ante: 10,
      carry_min: 2000,
    });
  table.members = [
    { uid: 1, pos: 0, point: 10000, name: "one" },
    { uid: 2, pos: 1, point: 10000, name: "two" },
  ];
  table.observers = [{ uid: 99 }];
  const io = { env: "dev", broadcast() {}, forEachPlayer() {} };
  engine.begin(io, table, now);
  const hand = table.hand!;
  assert.equal(engine.settle(io, table, now), true);
  const result = table.lastMahjongResult!;
  delete table.mahjongHistory;
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../../../cache/game-server/mahjong-history.ts");
    old.record(table, hand, result);
    const records = table.mahjongHistory!,
      record = records[0],
      saved = structuredClone(record);
    const detail = old.historyDetail(table, 1, 99)!;
    hand.events.push({
      uid: 1,
      pos: 0,
      type: 2,
      card: 1,
      inningRound: 0,
      paiList: [1],
      groupCards: [],
      time: now,
    });
    result.resultList[0].handCards.push(999);
    table.members[0].name = "renamed";
    assert.deepEqual(record, saved);
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    now += 8 * 3600000 - 1;
    next.record(table, hand, result);
    assert.equal(table.mahjongHistory, records);
    assert.equal(records[0], record);
    assert.equal(records.length, 1);
    assert.deepEqual(next.historyDetail(table, 1, 99), detail);
    assert.equal(next.historyDetail(table, 1, 12345), null);
    assert.equal(next.query(table, { roomId: 700001 }, 99).playBackList.length, 0);
    assert.equal(next.query(table, {}, 99).playBackList.length, 1);
    now++;
    assert.equal(next.historyDetail(table, 1, 99), null);
    assert.equal(next.query(table, {}, 99).playBackList.length, 0);
    assert.equal(
      record.time,
      saved.time,
      "hot replacement and duplicate writes never renew history",
    );
  } finally {
    runtime.close();
  }
});
