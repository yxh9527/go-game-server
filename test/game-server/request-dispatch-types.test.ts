import assert from "node:assert/strict";
import test from "node:test";
import { createRequestDispatcher } from "../../game-server/src/session-control";
import type {
  RequestDispatchContext,
  RequestDispatchRuntime,
  ControlSocket,
  ControlSocketState,
} from "../../game-server/src/types";
import { MAX_FRAME_BYTES, encodeFrame } from "../../game-server/src/codec";
import { SEND } from "../../game-server/src/messages";
import * as sessionControlModule from "../../game-server/src/session-control";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
const socket = (): ControlSocket => ({
  readyState: 1,
  close() {
    this.readyState = 3;
  },
});
function fixture(authoritative = true) {
  const states = new WeakMap<ControlSocket, ControlSocketState>(),
    sent: { id: number; payload: unknown }[] = [],
    processed: unknown[] = [];
  let runs = 0,
    closes = 0;
  const runtime: RequestDispatchRuntime = {
    env: "prod",
    wallet: {
      authoritative,
      run(work) {
        runs++;
        return work();
      },
    },
  };
  const context: RequestDispatchContext = {
    runtime,
    codec: { MAX_FRAME_BYTES },
    SEND,
    send: (_ws, id, payload) => sent.push({ id, payload }),
    processMessage: (_ws, data) => {
      processed.push(data);
    },
    closeSession: () => {
      closes++;
    },
    sessions: {
      socketState(ws) {
        if (!states.has(ws)) states.set(ws, {});
        return states.get(ws)!;
      },
      async withSession<T>(_ws: ControlSocket, work: () => T | PromiseLike<T>) {
        return work();
      },
      serialize: <T>(_ws: ControlSocket, work: () => T | PromiseLike<T>) => work(),
    },
  };
  return {
    runtime,
    context,
    states,
    sent,
    processed,
    get runs() {
      return runs;
    },
    get closes() {
      return closes;
    },
  };
}

test("dispatch contracts retain the original raw message reference, exclude login actions and preserve native heartbeat and ticket transaction exemptions", async () => {
  const f = fixture(),
    dispatch = createRequestDispatcher(f.context),
    ws = socket(),
    data = encodeFrame(SEND.ROOM_LOGIN, { userId: 42 });
  await dispatch.onMessage(ws, data);
  assert.equal(f.processed[0], data);
  assert.equal(f.runs, 1);
  assert.equal(f.states.get(ws)!.actions, undefined);
  assert.equal(f.runtime.cashRequestAdmission!.pending, 0);
  await dispatch.onMessage(ws, encodeFrame(SEND.PING));
  await dispatch.onMessage(ws, encodeFrame(SEND.ROOM_PING));
  assert.equal(f.runs, 1);
  f.runtime.scratchTickets = { authoritative: true };
  for (const id of [3701, 3702, 3703, 3704, 6127, 6121, 6221])
    await dispatch.onMessage(ws, encodeFrame(id, {}));
  assert.equal(f.runs, 1);
  assert.equal(f.states.get(ws)!.actions!.size, 0);
  const verify = () => {
    // @ts-expect-error Per-socket pending counters retain numeric progress.
    f.states.get(ws)!.pendingMessages = "busy";
    // @ts-expect-error Dispatch wiring requires original close cleanup capability.
    createRequestDispatcher({ ...f.context, closeSession: 42 });
  };
  void verify;
});

test("real dispatcher replacement shares full instance admission and older requests release only their original pending counters", async () => {
  const f = fixture(),
    gate = deferred();
  let queued = 0;
  f.runtime.wallet.run = async (work) => {
    queued++;
    await gate.promise;
    return work();
  };
  try {
    const old: typeof import("../../game-server/src/session-control") = sessionControlModule,
      first = old.createRequestDispatcher(f.context),
      sockets = Array.from({ length: 5 }, socket),
      pending: Promise<unknown>[] = [];
    for (const ws of sockets.slice(0, 4))
      for (let count = 0; count < 64; count++)
        pending.push(first.onMessage(ws, encodeFrame(SEND.SEARCH_MY_POINT)));
    const owner = f.runtime.cashRequestAdmission!;
    assert.equal(owner.pending, 256);
    assert.equal(queued, 256);
    const next: typeof import("../../game-server/src/session-control") = sessionControlModule,
      second = next.createRequestDispatcher(f.context);
    await second.onMessage(sockets[4], encodeFrame(SEND.SEARCH_MY_POINT));
    assert.equal(f.runtime.cashRequestAdmission, owner);
    assert.equal(queued, 256);
    assert.equal(f.sent.at(-1)!.id, 9999);
    assert.equal(f.states.get(sockets[4])!.pendingMessages, undefined);
    await second.onMessage(sockets[4], encodeFrame(SEND.PING));
    assert.equal(queued, 256);
    assert.equal(f.processed.length, 1);
    gate.resolve();
    await Promise.all(pending);
    assert.equal(owner.pending, 0);
    assert.equal(f.processed.length, 257);
    for (const ws of sockets.slice(0, 4)) {
      assert.equal(f.states.get(ws)!.pendingMessages, 0);
      assert.equal(f.states.get(ws)!.actions!.size, 0);
    }
    await second.onMessage(sockets[4], encodeFrame(SEND.SEARCH_MY_POINT));
    assert.equal(queued, 257);
    assert.equal(owner.pending, 0);
  } finally {
    gate.resolve();
  }
});

test("authenticated room-pool list controls remain available when the player cash queue is full", async () => {
  const f = fixture(),
    gate = deferred();
  let queued = 0;
  f.runtime.wallet.run = async (work) => {
    queued++;
    await gate.promise;
    return work();
  };
  try {
    const dispatch = createRequestDispatcher(f.context),
      sockets = Array.from({ length: 5 }, socket),
      pending: Promise<unknown>[] = [];
    for (const ws of sockets.slice(0, 4))
      for (let count = 0; count < 64; count++)
        pending.push(dispatch.onMessage(ws, encodeFrame(SEND.SEARCH_MY_POINT)));
    assert.equal(f.runtime.cashRequestAdmission!.pending, 256);
    assert.equal(queued, 256);

    const control = Buffer.from(
      JSON.stringify({
        type: "room-pool",
        action: "list",
        userId: 42,
        token: "valid-token",
      }),
    );
    await dispatch.onMessage(sockets[4], control);
    assert.equal(f.processed.length, 1);
    assert.equal(f.processed[0], control);
    const resume = Buffer.from(JSON.stringify({
      type: "room-pool", action: "resume-seat", userId: 42, token: "valid-token",
    }));
    await dispatch.onMessage(sockets[4], resume);
    assert.equal(f.processed[1], resume);
    assert.equal(queued, 256);
    assert.equal(f.runtime.cashRequestAdmission!.pending, 256);
    assert.equal(f.states.get(sockets[4])!.pendingMessages, 0);

    gate.resolve();
    await Promise.all(pending);
    assert.equal(f.runtime.cashRequestAdmission!.pending, 0);
  } finally {
    gate.resolve();
  }
});

test("replacement close wrappers return the original close task and wait for accepted local actions before the original cleanup", async () => {
  const f = fixture(false),
    gate = deferred(),
    ws = socket();
  let newCloses = 0;
  f.context.processMessage = async () => gate.promise;
  try {
    const old: typeof import("../../game-server/src/session-control") = sessionControlModule,
      first = old.createRequestDispatcher(f.context),
      pending = first.onMessage(ws, encodeFrame(SEND.SEARCH_MY_POINT)),
      closing = first.onClose(ws),
      state = f.states.get(ws)!;
    assert.equal(state.closed, true);
    assert.equal(state.closeTask, closing);
    await Promise.resolve();
    assert.equal(f.closes, 0);
    const next: typeof import("../../game-server/src/session-control") = sessionControlModule,
      second = next.createRequestDispatcher({
        ...f.context,
        closeSession() {
          newCloses++;
        },
      });
    assert.equal(second.onClose(ws), closing);
    await second.onMessage(ws, encodeFrame(SEND.SEARCH_MY_POINT));
    assert.equal(state.actions!.size, 1);
    assert.equal(newCloses, 0);
    gate.resolve();
    await pending;
    await closing;
    assert.equal(f.closes, 1);
    assert.equal(newCloses, 0);
    assert.equal(state.closeTask, undefined);
    assert.equal(state.actions!.size, 0);
    assert.equal(state.pendingMessages, 0);
  } finally {
    gate.resolve();
  }
});

test("synchronous wallet and session coordination failures release admission without retaining actions or masking the original error", async () => {
  const f = fixture(),
    ws = socket(),
    failure = Error("original wallet failure");
  f.runtime.wallet.run = () => {
    throw failure;
  };
  const dispatch = createRequestDispatcher(f.context);
  await assert.rejects(
    dispatch.onMessage(ws, encodeFrame(SEND.SEARCH_MY_POINT)),
    (error) => error === failure,
  );
  assert.equal(f.states.get(ws)!.pendingMessages, 0);
  assert.equal(f.runtime.cashRequestAdmission!.pending, 0);
  assert.equal(f.states.get(ws)!.actions, undefined);
  f.runtime.wallet.run = (work) => work();
  f.runtime.bus = { gameSessions: {} };
  f.context.sessions.withSession = () => {
    throw failure;
  };
  await assert.rejects(
    dispatch.onMessage(ws, encodeFrame(SEND.SEARCH_MY_POINT)),
    (error) => error === failure,
  );
  assert.equal(f.runtime.cashRequestAdmission!.pending, 0);
  assert.equal(f.states.get(ws)!.pendingMessages, 0);
  assert.equal(f.processed.length, 0);
  await dispatch.onMessage(ws, Buffer.alloc(MAX_FRAME_BYTES + 1));
  assert.equal(f.states.get(ws)!.closed, true);
  assert.equal(ws.readyState, 3);
  assert.equal(f.runtime.cashRequestAdmission!.pending, 0);
});
