import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { adaptSeatStartPrompt } from "../../hall/src/client/seat-start-prompt";

const clientRoot = path.resolve("static/client/2.0.1279/assets");

test("ordinary seat-game start broadcasts hide the full-start prompt", () => {
  for (const bundle of [
    "Holdem",
    "Zjh",
    "Dznn",
    "Dzjh",
    "Sgay",
    "KszQznn",
    "Sss",
    "Bjk",
    "Csmj",
    "Jsmj",
  ]) {
    const directory = path.join(clientRoot, bundle);
    const file = fs.readdirSync(directory).find((name) => /^index\..+\.js$/.test(name));
    assert.ok(file, "missing client bundle " + bundle);
    const original = fs.readFileSync(path.join(directory, file), "utf8");
    const adapted = adaptSeatStartPrompt(original);
    assert.notEqual(adapted, original, bundle + " was not adapted");
    assert.match(adapted, /\['roomState'\]!==2/);
    assert.equal(
      (adapted.match(/gameStartNum/g) || []).length,
      (original.match(/gameStartNum/g) || []).length,
      bundle + " game-specific start counts changed",
    );
    if (original.includes("reflashGameState")) {
      assert.match(adapted, /arguments\[0\].*startGameBtNd/);
      assert.match(adapted, /inviteFriendBtNd\)r\.inviteFriendBtNd\.active=false/);
    }
  }
});

test("a ready robot seat does not hide the prompt before the room enters play", () => {
  const source =
    "x['prototype']['checkToShowStartGameAndInviteFriend']=function(){if(!a['roomStart'])this.show();};";
  const adapted = adaptSeatStartPrompt(source);
  assert.match(adapted, /a\['roomState'\]!==2/);
  assert.doesNotMatch(adapted, /a\['roomStart'\]/);
});

test("bundles without a game-state handler remain unchanged", () => {
  const source = "window.client = true;";
  assert.equal(adaptSeatStartPrompt(source), source);
});
