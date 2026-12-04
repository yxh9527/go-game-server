import assert from "node:assert/strict";
import test from "node:test";
const { SeatGame } = await import(
  new URL("../../../game-server/src/core/SeatGame.ts?v=0", import.meta.url).href
);
const { HundredGame } = await import(
  new URL("../../../game-server/src/core/HundredGame.ts?v=0", import.meta.url).href
);
const { SlotsGame } = await import(
  new URL("../../../game-server/src/core/SlotsGame.ts?v=0", import.meta.url).href
);
import holdem from "../../../game-server/src/games/holdem/index.ts";
import baccarat from "../../../game-server/src/games/baccarat/index.ts";
import mjhl from "../../../game-server/src/games/ggl-mjhl/index.ts";
import queen from "../../../game-server/src/games/ggl-queen/index.ts";
import zjh from "../../../game-server/src/games/zjh/index.ts";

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

test("seat games hot load the matching base class version", async () => {
  for (const version of ["shared-base-1", "shared-base-2"]) {
    const { SeatGame: Base } = await import(
      "../../../game-server/src/core/SeatGame.ts?v=" + version
    );
    const { HoldemGame } = await import(
      "../../../game-server/src/games/holdem/HoldemGame.ts?v=" + version
    );
    const { ZjhGame } = await import("../../../game-server/src/games/zjh/ZjhGame.ts?v=" + version);
    assert.ok(new HoldemGame() instanceof Base);
    assert.ok(new ZjhGame() instanceof Base);
    for (const Game of [HoldemGame, ZjhGame]) {
      for (const name of [
        "tick",
        "queueStart",
        "buyIn",
        "onSitDown",
        "onCarryScore",
        "onStandUp",
        "afterRound",
        "createTable",
        "roomInfo",
        "watch",
        "onJoin",
        "onLeave",
      ]) {
        assert.equal(
          Game.prototype[name],
          Base.prototype[name],
          name + " must use the shared implementation",
        );
      }
    }
  }
});

test("hundred games hot load the matching shared robot base version", async () => {
  for (const version of ["hundred-base-1", "hundred-base-2"]) {
    const { HundredGame: Base } = await import(
      "../../../game-server/src/core/HundredGame.ts?v=" + version
    );
    const { BaccaratGame } = await import(
      "../../../game-server/src/games/baccarat/BaccaratGame.ts?v=" + version
    );
    const { HundredHoldemGame } = await import(
      "../../../game-server/src/games/hundred-holdem/HundredHoldemGame.ts?v=" + version
    );
    for (const Game of [BaccaratGame, HundredHoldemGame]) {
      assert.ok(new Game() instanceof Base);
      assert.equal(
        Game.prototype.tickRobots,
        Base.prototype.tickRobots,
        "reuse common hundred robot traffic",
      );
    }
    assert.equal(
      BaccaratGame.prototype.tick,
      Base.prototype.tick,
      "cycle games inherit the shared scheduler",
    );
  }
});
