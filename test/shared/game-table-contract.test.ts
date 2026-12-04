import test from "node:test";
import assert from "node:assert/strict";
import type { GameTable, RoomState, GameRuntime } from "../../shared/types.ts";
import { GameBase } from "../../game-server/src/core/GameBase.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { createHandler } from "../../game-server/src/create-handler.ts";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";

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

test("real handler replacement retains common room tasks, proof maps, members and lifetime without duplicating work", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    registry = createRegistry(),
    game = new GameBase({ id: "holdem", kind: "normal", roomTypes: [19] });
  const createdAt = Date.now() - 1000,
    table: GameTable = {
      ...game.createTable(700000, 19, { play_mode: 0 }),
      members: [{ uid: 42, pos: 0, point: 500 }],
      observers: [],
      phase: "playing",
      createdAt,
      expiresAt: createdAt + 8 * 60 * 60 * 1000,
      hand: { marker: "accepted" },
      closureTask: gate,
      admissionTask: gate,
      partialCarryOutTask: gate,
      hundredCycleTask: gate,
      fairCodes: new Map(),
      fairPersistence: { pending: new Map(), messages: [], bytes: 0, task: null },
    };
  registry.setTable(table.roomId, table, 7, "holdem");
  const original = {
    members: table.members,
    hand: table.hand,
    codes: table.fairCodes,
    persistence: table.fairPersistence,
    expiresAt: table.expiresAt,
  };
  let loads = 0,
    persists = 0;
  const runtime: GameRuntime = {
    env: "dev",
    hotVersion: "common-room-before",
    registry,
    configs: [],
    findConfig: () => null,
    wallet: {
      load() {
        loads++;
      },
      persist() {
        persists++;
      },
    },
    log: {
      info() {},
      warn() {},
      error(...values: unknown[]) {
        assert.fail(values.map(String).join(" "));
      },
    },
  };
  const received: NonNullable<ReturnType<typeof decodeFrame>>[] = [],
    socket = {
      readyState: 1,
      send(raw: Buffer) {
        const frame = decodeFrame(raw);
        if (frame) received.push(frame);
      },
    };
  try {
    const before = await createHandler(runtime);
    runtime.hotVersion = "common-room-after";
    const after = await createHandler(runtime);
    assert.equal(registry.getTable(700000, 7, "holdem"), table);
    assert.equal(table.members, original.members);
    assert.equal(table.hand, original.hand);
    assert.equal(table.fairCodes, original.codes);
    assert.equal(table.fairPersistence, original.persistence);
    assert.equal(table.createdAt, createdAt);
    assert.equal(table.expiresAt, original.expiresAt);
    for (const task of [
      table.closureTask,
      table.admissionTask,
      table.partialCarryOutTask,
      table.hundredCycleTask,
    ])
      assert.equal(task, gate);
    await before.onMessage(socket, encodeFrame(SEND.PING));
    await after.onMessage(socket, encodeFrame(SEND.ROOM_PING));
    assert.deepEqual(
      received.map((frame) => frame.msgid),
      [PUSH.PING, PUSH.ROOM_PING],
    );
    assert.equal(loads, 0);
    assert.equal(persists, 0);
    assert.equal(table.members![0].point, 500);
    assert.equal(table.admissionTask, gate);
  } finally {
    release();
  }
});
