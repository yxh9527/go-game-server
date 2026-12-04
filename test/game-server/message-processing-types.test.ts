import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createMessageProcessor } from "../../game-server/src/session-control.ts";
import type {
  MessageProcessingContext,
  MessageRuntime,
  MessageSocket,
  MessageSession,
  BusinessMessagePayload,
} from "../../game-server/src/message-processing-types.ts";
import type {
  ControlSocket,
  ControlSocketState,
} from "../../game-server/src/session-control-types.ts";
import type { GameRuntime } from "../../shared/types.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";
import * as codec from "../../game-server/src/codec.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
function fixture() {
  const states = new WeakMap<ControlSocket, ControlSocketState>(),
    peers = new Map<ControlSocket, MessageSession>();
  const events: { name: string; value?: unknown }[] = [],
    warnings: unknown[][] = [],
    sent: { id: number; payload: unknown }[] = [];
  const runtime: MessageRuntime = {
    env: "dev",
    registry: { session: (socket) => peers.get(socket) || null },
    log: { warn: (...values) => warnings.push(values), info() {} },
  };
  const context: MessageProcessingContext = {
    runtime: runtime as unknown as GameRuntime,
    codec,
    SEND,
    PUSH,
    send: (_ws, id, payload) => sent.push({ id, payload }),
    async internalRoomPool(_ws, body) {
      events.push({ name: "pool", value: body });
    },
    tournament: {
      async handle(_ws, body) {
        events.push({ name: "tournament", value: body });
      },
    },
    roomLogin: {
      login(_ws, payload, session) {
        events.push({ name: "login", value: { payload, session } });
        return Promise.resolve("login-result");
      },
    },
    cashWallet: {
      async refreshCarry(session) {
        events.push({ name: "carry", value: session });
        return null;
      },
    },
    async finishPendingJoin(session) {
      const task = session.roomJoinTask;
      try {
        await task;
      } finally {
        if (session.roomJoinTask === task) delete session.roomJoinTask;
      }
    },
    sessions: {
      socketState(socket) {
        if (!states.has(socket)) states.set(socket, {});
        return states.get(socket)!;
      },
      async verify(_ws, session) {
        events.push({ name: "verify", value: session });
        return true;
      },
    },
    processGameMessage(ws, id, payload, session, current) {
      events.push({ name: "game", value: { ws, id, payload, session, current } });
      return payload;
    },
  };
  const socket: MessageSocket = { readyState: 1, send() {} };
  return {
    runtime,
    context,
    socket,
    states,
    peers,
    events,
    warnings,
    sent,
    processor: createMessageProcessor(context),
  };
}

test("processor contracts keep raw input and decoded payload identity while JSON controls retain original size and parse boundaries", async () => {
  const f = fixture();
  for (const text of [
    "{",
    '{"type":"unknown"}',
    '{"type":"room-pool","pad":"' + "x".repeat(8192) + '"}',
  ])
    await f.processor.processMessage(f.socket, Buffer.from(text));
  assert.equal(f.events.length, 0);
  await f.processor.processMessage(
    f.socket,
    Buffer.from('{"type":"room-pool","userId":"42","token":17}'),
  );
  assert.deepEqual(f.events.at(-1), {
    name: "pool",
    value: { type: "room-pool", userId: "42", token: 17 },
  });
  await f.processor.processMessage(
    f.socket,
    Buffer.from('{"type":"tournament-control","pad":"' + "x".repeat(8192) + '"}'),
  );
  assert.equal(f.events.at(-1)!.name, "tournament");
  const count = f.events.length;
  await f.processor.processMessage(
    f.socket,
    Buffer.from('{"type":"tournament-control","pad":"' + "x".repeat(1024 * 1024) + '"}'),
  );
  assert.equal(f.events.length, count);
  await f.processor.processMessage(f.socket, Buffer.from([0]));
  assert.equal(f.warnings.length, 1);
  f.context.sessions.socketState(f.socket).closed = true;
  await f.processor.processMessage(f.socket, Buffer.from('{"type":"room-pool"}'));
  assert.equal(f.events.length, count);
  const raw = codec.encodeFrame(SEND.SEARCH_MY_POINT),
    marker = { uninterpreted: ["original"] };
  f.context.sessions.socketState(f.socket).closed = false;
  f.peers.set(f.socket, { userId: 42, authenticated: true });
  const processor = createMessageProcessor({
    ...f.context,
    codec: {
      decodeFrame(input) {
        assert.equal(input, raw);
        return { msgid: SEND.SEARCH_MY_POINT, flags: 128, payload: marker };
      },
    },
  });
  assert.equal(await processor.processMessage(f.socket, raw), marker);
  const verify = () => {
    const body: BusinessMessagePayload = { roomId: "700000" };
    // @ts-expect-error Untrusted room IDs are not numeric until existing business conversion.
    const id: number = body.roomId;
    void id;
    // @ts-expect-error Message sockets must support the original JSON and binary sender.
    processor.processMessage({ readyState: 1 }, raw);
    // @ts-expect-error A parsed frame does not promise object-only payloads.
    const frame: typeof codec.decodeFrame = () => ({ msgid: 1, flags: 0, payload: () => 0 });
    void frame;
  };
  void verify;
});

test("binary messages keep original session verification, heartbeat and login precedence without entering business branches", async () => {
  const f = fixture();
  await f.processor.processMessage(f.socket, codec.encodeFrame(SEND.PING));
  assert.equal(f.sent.at(-1)!.id, PUSH.PING);
  assert.equal(f.events[0].name, "verify");
  assert.equal(f.events[0].value, null);
  await f.processor.processMessage(f.socket, codec.encodeFrame(SEND.ROOM_PING));
  assert.equal(f.sent.at(-1)!.id, PUSH.ROOM_PING);
  assert.equal(
    await f.processor.processMessage(
      f.socket,
      codec.encodeFrame(SEND.ROOM_LOGIN, { userId: "42" }),
    ),
    "login-result",
  );
  assert.deepEqual(f.events.at(-1)!.value, { payload: { userId: "42" }, session: null });
  const session: MessageSession = { userId: 42, authenticated: true };
  f.peers.set(f.socket, session);
  for (const blocked of [{ superseded: true }, { roomClosing: true }]) {
    Object.assign(session, blocked);
    const count = f.events.length;
    await f.processor.processMessage(f.socket, codec.encodeFrame(SEND.PING));
    assert.equal(f.events.length, count);
    delete session.superseded;
    delete session.roomClosing;
  }
  f.context.sessions.verify = async () => false;
  const count = f.sent.length;
  await f.processor.processMessage(f.socket, codec.encodeFrame(SEND.ROOM_PING));
  assert.equal(f.sent.length, count);
  session.authenticated = false;
  assert.equal(
    await f.processor.processMessage(f.socket, codec.encodeFrame(SEND.ROOM_LOGIN, 7)),
    "login-result",
  );
  assert.deepEqual(f.events.at(-1)!.value, { payload: 7, session });
  assert.equal(
    f.events.some((event) => event.name === "game"),
    false,
  );
});

test("pending login is reread and carry/join waits cannot dispatch after the original connection or session becomes invalid", async () => {
  const waiting = fixture(),
    login = deferred();
  waiting.context.sessions.socketState(waiting.socket).loginTask = login.promise;
  const pending = waiting.processor.processMessage(
    waiting.socket,
    codec.encodeFrame(SEND.SEARCH_MY_POINT),
  );
  await Promise.resolve();
  const accepted: MessageSession = { userId: 42, authenticated: true };
  waiting.peers.set(waiting.socket, accepted);
  login.resolve();
  await pending;
  assert.equal((waiting.events.at(-1)!.value as { session: MessageSession }).session, accepted);
  for (const stage of ["carry", "join"] as const)
    for (const reason of ["rebound", "closed", "superseded", "unauthenticated"] as const) {
      const f = fixture(),
        gate = deferred(),
        entered = deferred(),
        session: MessageSession = { userId: 42, authenticated: true };
      f.peers.set(f.socket, session);
      if (stage === "carry") {
        f.runtime.env = "prod";
        f.context.cashWallet.refreshCarry = async () => {
          entered.resolve();
          await gate.promise;
          return null;
        };
      } else {
        session.roomJoinTask = gate.promise;
        const original = f.context.finishPendingJoin;
        f.context.finishPendingJoin = async (account) => {
          entered.resolve();
          await original(account);
        };
      }
      const processor = createMessageProcessor(f.context),
        pending = processor.processMessage(f.socket, codec.encodeFrame(SEND.SEARCH_MY_POINT));
      await entered.promise;
      if (reason === "rebound") f.peers.set(f.socket, { ...session });
      else if (reason === "closed") f.context.sessions.socketState(f.socket).closed = true;
      else if (reason === "superseded") session.superseded = true;
      else session.authenticated = false;
      gate.resolve();
      await pending;
      assert.equal(
        f.events.some((event) => event.name === "game"),
        false,
        stage + "/" + reason,
      );
    }
  const join = fixture(),
    gate = deferred(),
    session: MessageSession = { userId: 42, authenticated: true, roomJoinTask: gate.promise };
  join.peers.set(join.socket, session);
  await join.processor.processMessage(join.socket, codec.encodeFrame(SEND.SEND_JOIN_ROOM));
  assert.equal(join.events.at(-1)!.name, "game");
  assert.equal(session.roomJoinTask, gate.promise);
  gate.resolve();
});

test("actual processor replacement retains the old in-flight business closure and both versions consult the resident session identity", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred(),
    versions: string[] = [],
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/session-control.ts", import.meta.url)),
    ]);
  const session: MessageSession = { userId: 42, authenticated: true };
  f.peers.set(f.socket, session);
  f.runtime.env = "prod";
  let refreshes = 0;
  f.context.cashWallet.refreshCarry = async () => {
    if (++refreshes === 1) {
      entered.resolve();
      await gate.promise;
    }
    return null;
  };
  let current: (() => boolean) | undefined;
  try {
    hot.write(0);
    const old = (await hot.load(0, 0)) as typeof import("../../game-server/src/session-control.ts"),
      first = old.createMessageProcessor({
        ...f.context,
        processGameMessage(_ws, _id, _payload, _session, isCurrent) {
          current = isCurrent;
          versions.push("old");
        },
      });
    const pending = first.processMessage(f.socket, codec.encodeFrame(SEND.SEARCH_MY_POINT));
    await entered.promise;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      second = next.createMessageProcessor({
        ...f.context,
        processGameMessage() {
          versions.push("new");
        },
      });
    assert.notEqual(old.createMessageProcessor, next.createMessageProcessor);
    await second.processMessage(f.socket, codec.encodeFrame(SEND.SEARCH_MY_POINT));
    gate.resolve();
    await pending;
    assert.deepEqual(versions, ["new", "old"]);
    assert.equal(f.peers.get(f.socket), session);
    assert.equal(current!(), true);
    f.peers.set(f.socket, { ...session });
    assert.equal(current!(), false);
  } finally {
    gate.resolve();
    hot.close();
  }
});
