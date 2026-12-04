import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSessionControl } from "../../game-server/src/session-control.ts";
import type {
  ControlSocket,
  ControlSession,
  ControlRuntime,
  ControlHooks,
  ControlIdentity,
} from "../../game-server/src/session-control-types.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { createGameSessionStore } from "../../shared/rpc/game-session-store.ts";
import type { GameRuntime } from "../../shared/types.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

const socket = (): ControlSocket => ({
  readyState: 1,
  close() {
    this.readyState = 3;
  },
});
const session = (userId = 42): ControlSession => ({
  userId,
  agentId: 7,
  roomId: 700000,
  roomType: 19,
  gameId: "holdem",
  authenticated: true,
  loginIdentity: "identity",
  socketId: "socket-" + userId,
});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
function fixture() {
  const registry = createRegistry(),
    sent: { socket: ControlSocket; id: number; payload: unknown }[] = [],
    errors: unknown[][] = [];
  const runtime: GameRuntime = {
    registry,
    log: { info() {}, error: (...args: unknown[]) => errors.push(args) },
  };
  const hooks: ControlHooks = {
    kickId: 999,
    send: (socket, id, payload) => sent.push({ socket, id, payload }),
    close: (ws) => {
      registry.drop(ws);
    },
  };
  return {
    registry,
    runtime,
    hooks,
    sent,
    errors,
    state: () => (runtime as unknown as ControlRuntime).sessionControl!,
  };
}

test("session contracts keep caller credentials unknown and propagate generic serialized operation results", async () => {
  const f = fixture(),
    control = createSessionControl(f.runtime, f.hooks),
    ws = socket(),
    result = { saved: 7 };
  const serialized: { saved: number } = await control.serialize(ws, async () => result);
  assert.equal(serialized, result);
  const scoped = await control.withSession(ws, () => result);
  assert.equal(scoped, result);
  const identity: ControlIdentity = { token: { unvalidated: true }, deviceId: 42 };
  assert.equal(
    control.identity(identity),
    control.identity({ token: "[object Object]", deviceId: "42" }),
  );
  const verify = () => {
    // @ts-expect-error Raw identity values are not validated token strings.
    const token: string = identity.token;
    // @ts-expect-error Queue progress remains a Promise, not an arbitrary row.
    f.state().queues.set("7:42", 42);
    // @ts-expect-error Revocation transport requires original hook functions.
    createSessionControl(f.runtime, { send: 42, close: () => {}, kickId: 999 });
    void token;
  };
  void verify;
});

test("real controller replacement retains an eviction queue and revokes peers before awaiting close cleanup", async () => {
  const f = fixture(),
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/session-control.ts", import.meta.url)),
    ]),
    gate = deferred(),
    started = deferred(),
    deliveries: (() => unknown)[] = [];
  const previous = socket(),
    second = socket(),
    third = socket(),
    oldSession = session(),
    newSession = { ...session(), socketId: "second" },
    thirdSession = { ...session(), socketId: "third" };
  f.registry.bind(previous, oldSession);
  f.runtime.wallet = { deliver: (work: () => unknown) => deliveries.push(work) };
  f.hooks.close = async (ws) => {
    if (ws === previous) {
      started.resolve();
      await gate.promise;
    }
    f.registry.drop(ws);
  };
  try {
    hot.write(0);
    const old: typeof import("../../game-server/src/session-control.ts") = await hot.load(0, 0),
      first = old.createSessionControl(f.runtime, f.hooks),
      pending = first.accept(second, newSession, 1);
    await started.promise;
    assert.equal(oldSession.superseded, true);
    assert.equal(oldSession.authenticated, false);
    assert.equal(previous.readyState, 1);
    assert.equal(f.sent.length, 1);
    const state = f.state(),
      queue = state.queues.get("7:42");
    hot.write(1);
    const next: typeof import("../../game-server/src/session-control.ts") = await hot.load(0, 1),
      controller = next.createSessionControl(f.runtime, f.hooks),
      following = controller.accept(third, thirdSession, 2);
    assert.equal(f.state(), state);
    assert.equal(f.registry.session(third), null);
    assert.notEqual(state.queues.get("7:42"), queue);
    assert.equal(f.sent.length, 1);
    gate.resolve();
    assert.equal(await pending, true);
    assert.equal(await following, true);
    assert.equal(newSession.superseded, true);
    assert.equal(f.registry.session(third), thirdSession);
    assert.equal(f.registry.session(second), null);
    assert.equal(f.sent.length, 2);
    assert.equal(state.queues.size, 0);
    for (const work of deliveries) work();
    assert.equal(previous.readyState, 3);
    assert.equal(second.readyState, 3);
    assert.equal(third.readyState, 1);
  } finally {
    gate.resolve();
    hot.close();
  }
});

test("lease renewal revokes a failed owner even when another renewal rejects and preserves the original rejection", async () => {
  const f = fixture(),
    distributed = createGameSessionStore({ instanceId: "typed-renewal" }),
    failure = Error("original renewal transport failure"),
    calls: number[] = [];
  f.runtime.bus = { gameSessions: distributed };
  distributed.renew = async (entry) => {
    calls.push(entry.userId!);
    if (entry.userId === 42) return 0;
    throw failure;
  };
  const first = socket(),
    second = socket(),
    one = { ...session(42), loginId: "first" },
    two = { ...session(43), loginId: "second" };
  f.registry.bind(first, one);
  f.registry.bind(second, two);
  const control = createSessionControl(f.runtime, f.hooks);
  try {
    await assert.rejects(control.renewAll(), (error) => error === failure);
    assert.deepEqual(calls, [42, 43]);
    assert.equal(one.superseded, true);
    assert.equal(one.authenticated, false);
    assert.equal(first.readyState, 3);
    assert.equal(second.readyState, 1);
    assert.equal(two.superseded, undefined);
    assert.equal(f.sent.length, 1);
  } finally {
    f.state().unsubscribe?.();
    await distributed.close();
  }
});

test("original coordinator ownership gates scoped work and release cannot clear a replacement login", async () => {
  const f = fixture(),
    distributed = createGameSessionStore({ instanceId: "typed-session-scope" });
  f.runtime.bus = { gameSessions: distributed };
  const control = createSessionControl(f.runtime, f.hooks),
    first = socket(),
    second = socket(),
    one = { ...session(), loginId: "original-login" },
    two = {
      ...session(),
      loginId: "replacement-login",
      socketId: "replacement",
      loginIdentity: "other",
    };
  try {
    assert.equal(await control.accept(first, one, 1), true);
    const result = { done: 9 };
    assert.equal(await control.withSession(first, async () => result), result);
    assert.equal(await control.accept(second, two, 2), true);
    assert.equal(one.superseded, true);
    assert.equal(await control.verify(first, one), false);
    await control.release(one);
    assert.equal(await control.verify(second, two), true);
    let actions = 0;
    one.authenticated = true;
    f.registry.bind(first, one);
    assert.equal(
      await control.withSession(first, () => {
        actions++;
        return result;
      }),
      false,
    );
    assert.equal(actions, 0);
    assert.equal(await control.withSession(second, () => result), result);
    assert.equal(f.registry.session(second), two);
  } finally {
    f.state().unsubscribe?.();
    await distributed.close();
  }
});
