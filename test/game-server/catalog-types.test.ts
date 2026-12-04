import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadGames, gameOf } from "../../game-server/src/games/catalog.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

test("typed catalog classifies every real default entry and preserves its dispatcher metadata without creating a room", async () => {
  const games = await loadGames("typed-catalog-metadata");
  assert.equal(games.list.length, 21);
  for (const game of games.list) {
    assert.equal(typeof game.id, "string");
    assert.equal(typeof game.createTable, "function");
    assert.equal(typeof game.onMessage, "function");
    assert.equal(typeof game.tick, "function");
    assert.equal(typeof game.onLeave, "function");
    for (const roomType of game.roomTypes) {
      assert.equal(gameOf(games, roomType), game);
      assert.equal(gameOf(games, String(roomType)), game);
    }
    if (game.kind === "hundred") {
      assert.equal(typeof game.placeBet, "function");
      assert.equal(typeof game.betOptions, "function");
      assert.equal(typeof game.enterSnapshot, "function");
      assert.equal(typeof game.engine, "object");
    }
  }
  assert.equal(gameOf(games, "invalid"), null);
  assert.equal(gameOf(games, 999999), null);
  assert.equal(gameOf(games, 19), gameOf(games, 101));
});

test("typed catalog replacement retains unchanged default instances and the original resident table references", async () => {
  const runtime = historyFixture([
    fileURLToPath(new URL("../../game-server/src/games/catalog.ts", import.meta.url)),
  ]);
  try {
    runtime.write(0);
    const old = (await runtime.load(
      0,
      0,
    )) as typeof import("../../game-server/src/games/catalog.ts");
    const first = await old.loadGames("typed-catalog-before");
    const game = old.gameOf(first, 25)!;
    const table = game.createTable(700000, 25, { ante: 10, carry_min: 100 });
    table.members.push({ uid: 42, pos: 0, point: 500 });
    const members = table.members,
      person = members[0],
      stats = table.roomFeatures;
    runtime.write(1);
    const next = (await runtime.load(0, 1)) as typeof old;
    const after = await next.loadGames("typed-catalog-after");
    assert.notEqual(first, after);
    assert.notEqual(first.byRoomType, after.byRoomType);
    assert.deepEqual([...first.byRoomType.keys()], [...after.byRoomType.keys()]);
    for (let i = 0; i < first.list.length; i++) assert.equal(after.list[i], first.list[i]);
    assert.equal(next.gameOf(after, "25"), game);
    assert.equal(table.members, members);
    assert.equal(table.members[0], person);
    assert.equal(table.roomFeatures, stats);
    assert.equal(person.point, 500);
  } finally {
    runtime.close();
  }
});
