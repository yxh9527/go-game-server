import assert from "node:assert/strict";
import test from "node:test";
import { cardName, makeDeck, rankValue, shuffle } from "../../../game-server/src/core/cards/deck";

test("the shared deck preserves wire IDs, suits and ace-high poker ranks", () => {
  assert.deepEqual(
    makeDeck(),
    Array.from({ length: 52 }, (_, i) => i),
  );
  assert.deepEqual([41, 28, 12, 26, 39].map(cardName), [
    "SPADE_3",
    "HEART_3",
    "DIAMOND_K",
    "HEART_A",
    "SPADE_A",
  ]);
  assert.deepEqual([0, 1, 12, 13, 51].map(rankValue), [14, 2, 13, 14, 13]);
});

test("shuffling works on a game's own deck without changing its template or losing duplicates", () => {
  const tiles = Object.freeze([29, 29, 0, 8]);
  const shuffled = shuffle(tiles, () => 0);
  assert.deepEqual(shuffled, [29, 0, 8, 29]);
  assert.deepEqual(tiles, [29, 29, 0, 8]);
});
