import assert from "node:assert/strict";
import test from "node:test";
import { SeatGame } from "../../../game-server/src/core/seat/SeatGame";
import { HundredGame } from "../../../game-server/src/core/hundred/HundredGame";
import { SlotsGame } from "../../../game-server/src/core/slots/SlotsGame";
import holdem from "../../../game-server/src/games/holdem/index";
import baccarat from "../../../game-server/src/games/baccarat/index";
import mjhl from "../../../game-server/src/games/ggl-mjhl/index";
import queen from "../../../game-server/src/games/ggl-queen/index";
import zjh from "../../../game-server/src/games/zjh/index";

test("concrete games extend the three bases", () => {
  assert.equal(holdem instanceof SeatGame, true);
  assert.equal(baccarat instanceof HundredGame, true);
  assert.equal(mjhl instanceof SlotsGame, true);
  assert.equal(queen instanceof SlotsGame, true);
  assert.equal(zjh instanceof SeatGame, true);
  assert.equal(holdem.kind, "normal");
  assert.equal(baccarat.kind, "hundred");
  assert.equal(mjhl.kind, "slots");
  assert.deepEqual(mjhl.roomTypes, [61]);
  assert.deepEqual(queen.roomTypes, [63]);
});
