import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { adaptSeatStartPrompt } from "../../client-web/src/seat-start-prompt";

const clientRoot = path.resolve("static/client/2.0.1279/assets");

test("ordinary seat-game start broadcasts hide the full-start prompt", () => {
  for (const bundle of ["Holdem", "Zjh", "Dznn", "Dzjh", "Sgay", "KszQznn"]) {
    const directory = path.join(clientRoot, bundle);
    const file = fs.readdirSync(directory).find((name) => /^index\..+\.js$/.test(name));
    assert.ok(file, "missing client bundle " + bundle);
    const original = fs.readFileSync(path.join(directory, file), "utf8");
    assert.match(original, /\['prototype'\]\['reflashGameState'\]=function/);
    const adapted = adaptSeatStartPrompt(original);
    assert.notEqual(adapted, original, bundle + " was not adapted");
    assert.match(adapted, /arguments\[0\].*startGameBtNd/);
    assert.match(adapted, /inviteFriendBtNd\)r\.inviteFriendBtNd\.active=false/);
  }
});

test("bundles without a game-state handler remain unchanged", () => {
  const source = "window.client = true;";
  assert.equal(adaptSeatStartPrompt(source), source);
});
