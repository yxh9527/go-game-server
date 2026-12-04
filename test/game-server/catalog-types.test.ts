import assert from "node:assert/strict";
import test from "node:test";
import { loadGames, gameOf } from "../../game-server/src/games/catalog";

test("typed catalog classifies every real default entry and preserves its dispatcher metadata without creating a room", async () => {
  const games = await loadGames();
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
