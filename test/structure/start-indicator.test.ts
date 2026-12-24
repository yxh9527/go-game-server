import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const clientRoot = resolve(process.cwd(), "static/client/2.0.1279/assets");

const gameStateBundles = [
  { path: "Zjh/index.df153.js", handler: "reflashGameState" },
  { path: "Dzjh/index.e6367.js", handler: "reflashGameState" },
  { path: "Dznn/index.46117.js", handler: "reflashGameState" },
  { path: "Holdem/index.55219.js", handler: "reflashGameState" },
  { path: "Sgay/index.93c81.js", handler: "reflashGameState" },
  { path: "KszQznn/index.b7fe0.js", handler: "reflashGameState" },
  { path: "Csmj/index.10773.js", handler: "onCurrentState" },
  { path: "Sss/index.5df27.js", handler: "onCurrentState" },
  { path: "Bjk/index.d9872.js", handler: "onBj21StatePush" },
] as const;

for (const bundle of gameStateBundles) {
  test(`${bundle.path} refreshes full-table start controls when the game state changes`, () => {
    const source = readFileSync(resolve(clientRoot, bundle.path), "utf8"),
      handlerAnchor = `['prototype']['${bundle.handler}']=function`,
      handlerStart = source.indexOf(handlerAnchor);

    assert.ok(handlerStart >= 0, `${bundle.handler} handler exists`);
    const stateHandler = source.slice(handlerStart, handlerStart + 1800);
    assert.match(stateHandler, /checkToShowStartGameAndInviteFriend/);
    assert.match(stateHandler, /_curStatus/);
  });
}

test("Jinhua start controls follow the native waiting and active game states", () => {
  const source = readFileSync(resolve(clientRoot, "Jsmj/index.2f932.js"), "utf8");

  assert.match(source, /WAITTING[^;]{0,100}checkToShowStartGameAndInviteFriend/);
  assert.match(source, /inviteFriendBtNd[^;]{0,100}active[^;]{0,20}!0x1/);
});
