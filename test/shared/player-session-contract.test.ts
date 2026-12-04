import test from "node:test";
import assert from "node:assert/strict";
import type { GameSession, PlayerSession, GameRuntime } from "../../shared/types.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { createHandler } from "../../game-server/src/create-handler.ts";
import { HoldemGame } from "../../game-server/src/games/holdem/HoldemGame.ts";
import { onTexasJoin } from "../../game-server/src/games/holdem/engine.ts";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";

test("shared session contracts constrain owned identity, pending work, notes and subscriptions without an arbitrary extension index", () => {
  const notes = new Map([[43, { remarkName: "private note" }]]),
    contexts = new Set([2]),
    session: GameSession = {
      userId: 42,
      agentId: 7,
      roomId: 700000,
      gameId: "holdem",
      wallet: 1000,
      authenticated: true,
      loginId: "login",
      socketId: "socket",
      loginRole: "primary",
      seatView: { key: "7/holdem/700000", offset: 2 },
      playerPanelNotes: notes,
      hundredSubscriptions: new Map([[580000, { gameId: "baccarat", roomId: 580000, contexts }]]),
      sgayHydrateUntil: 10,
      niuniuHydrateUntil: 20,
    };
  const partial: PlayerSession = {};
  assert.equal(partial.userId, undefined);
  assert.equal(session.playerPanelNotes, notes);
  assert.equal(session.hundredSubscriptions!.get(580000)!.contexts, contexts);
  const verify = () => {
    // @ts-expect-error Runtime-only extras need their own declared owner type.
    session.unreviewedState = {};
    // @ts-expect-error PlayerSession no longer bypasses the declared owner fields.
    partial.unreviewedAction();
    // @ts-expect-error Accepted identity fields remain numeric.
    session.userId = "42";
    // @ts-expect-error Login identifiers remain strings.
    session.loginId = 42;
    // @ts-expect-error Pending room tasks must be awaitable.
    session.roomJoinTask = 42;
    // @ts-expect-error Subscription contexts retain numeric identifiers.
    contexts.add("2");
    // @ts-expect-error Notes follow the actual player-note shape.
    session.playerPanelNotes!.set(43, { remarkName: 42 });
    // @ts-expect-error A seat view must carry its original room key.
    session.seatView = { offset: 2 };
    // @ts-expect-error Public names are interpreted by the display consumer, not promised strings.
    const name: string = session.name;
    void name;
  };
  void verify;
});

test("real holdem observer admission keeps unknown names and the original shared session unchanged", () => {
  const game = new HoldemGame(),
    table = game.createTable(700000, 19, { small_blind: 5, big_blind: 10, carry_min: 100 }),
    name = { legacy: "display value" },
    session: PlayerSession = { userId: 42, name, wallet: 1000 };
  const before = structuredClone(session),
    messages: { id: number; payload: unknown }[] = [];
  onTexasJoin((id, payload) => messages.push({ id, payload }), table, session, { isOb: true });
  assert.equal(table.observers[0].name, name);
  assert.equal(table.observers[0].uid, 42);
  assert.equal(table.members.length, 0);
  assert.deepEqual(session, before);
  assert.equal(session.name, name);
  onTexasJoin(() => {}, table, session, { isOb: true });
  assert.equal(table.observers.length, 1);
  assert.equal(session.wallet, 1000);
});

test("real handler replacement preserves session notes, selected views, subscription contexts and an older pending join", async () => {
  let finish!: () => void;
  const task = new Promise<void>((resolve) => (finish = resolve)),
    registry = createRegistry(),
    errors: unknown[][] = [];
  const runtime: GameRuntime = {
    env: "dev",
    hotVersion: "shared-session-before",
    registry,
    configs: [],
    findConfig: () => null,
    wallet: { async persist() {} },
    log: { info() {}, warn() {}, error: (...args: unknown[]) => errors.push(args) },
  };
  const notes = new Map([[43, { remarkName: "private" }]]),
    view = { key: "7/holdem/700000", offset: 2 },
    contexts = new Set([1, 2]),
    subscriptions = new Map([[580000, { gameId: "baccarat", roomId: 580000, contexts }]]);
  const session: PlayerSession = {
    userId: 42,
    agentId: 7,
    roomId: 700000,
    gameId: "holdem",
    authenticated: true,
    inRoom: true,
    wallet: 1000,
    playerPanelNotes: notes,
    seatView: view,
    hundredSubscriptions: subscriptions,
    roomJoinTask: task,
  };
  const frames: NonNullable<ReturnType<typeof decodeFrame>>[] = [],
    socket = {
      readyState: 1,
      send(raw: Buffer) {
        const frame = decodeFrame(raw);
        if (frame) frames.push(frame);
      },
    };
  registry.bind(socket, session);
  try {
    const before = await createHandler(runtime);
    runtime.hotVersion = "shared-session-after";
    const after = await createHandler(runtime);
    assert.equal(registry.session(socket), session);
    assert.equal(session.playerPanelNotes, notes);
    assert.equal(session.seatView, view);
    assert.equal(session.hundredSubscriptions, subscriptions);
    assert.equal(subscriptions.get(580000)!.contexts, contexts);
    assert.equal(session.roomJoinTask, task);
    await before.onMessage(socket, encodeFrame(SEND.PING));
    await after.onMessage(socket, encodeFrame(SEND.ROOM_PING));
    assert.deepEqual(
      frames.map((frame) => frame.msgid),
      [PUSH.PING, PUSH.ROOM_PING],
    );
    assert.equal(session.roomJoinTask, task);
    const pending = after.onMessage(socket, encodeFrame(SEND.SEARCH_MY_POINT));
    await Promise.resolve();
    assert.equal(session.roomJoinTask, task);
    finish();
    await pending;
    assert.equal(session.roomJoinTask, undefined);
    assert.equal(session.wallet, 1000);
    assert.equal(session.playerPanelNotes, notes);
    assert.equal(session.hundredSubscriptions, subscriptions);
    assert.deepEqual([...contexts], [1, 2]);
    assert.equal(errors.length, 0);
  } finally {
    finish();
  }
});
