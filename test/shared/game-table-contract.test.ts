import test from "node:test";
import assert from "node:assert/strict";
import type { GameTable, RoomState } from "../../shared/types";
import { GameBase } from "../../game-server/src/core/GameBase";

test("shared base tables constrain lifecycle tasks and proof ownership without an arbitrary extension index", () => {
  const game = new GameBase({ id: "holdem", kind: "normal", roomTypes: [19] }),
    task = Promise.resolve(),
    codes: NonNullable<GameTable["fairCodes"]> = new Map();
  const table: GameTable = {
    ...game.createTable(700000, 19, {}),
    members: [],
    observers: [],
    createdAt: 100,
    expiresAt: 1000,
    closureTask: task,
    admissionTask: task,
    partialCarryOutTask: task,
    hundredCycleTask: task,
    fairCodes: codes,
  };
  assert.equal(table.closureTask, task);
  assert.equal(table.fairCodes, codes);
  const compatible: RoomState = table;
  const verify = () => {
    // @ts-expect-error Common table code needs a declared game capability for private fields.
    table.unreviewedGameState = {};
    // @ts-expect-error The original room deadline is numeric.
    table.expiresAt = "1000";
    // @ts-expect-error A closure task is an actual Promise.
    table.closureTask = { pending: true };
    // @ts-expect-error Compatibility extensions cannot override a declared lifecycle capability.
    compatible.admissionTask = 42;
    // @ts-expect-error Per-room cycles use a Promise or the original null idle marker.
    table.hundredCycleTask = "busy";
    // @ts-expect-error Proof maps use numeric innings and actual FairProof entries.
    table.fairCodes!.set("1", {});
    // @ts-expect-error Proof backlog entries do not promise arbitrary strings.
    table.fairCodes!.set(1, "proof");
  };
  void verify;
});
