import assert from "node:assert/strict";
import test from "node:test";
import { adaptRoomUiResponse } from "../../client-web/src/room-ui-response";
import type {
  NativeNotifications,
  NativeRawSocket,
  NativeRoomSocket,
  NativeUnregisterView,
  NativeUnregisterProtocol,
} from "../../client-web/src/browser-response-types";
import type { ClientScriptAdapter } from "../../client-web/src/service-types";
import * as hundred from "../../client-web/src/hundred-cleanup-response";
import * as holdem from "../../client-web/src/holdem-replay-response";

function notifications() {
  const listeners = new Map<string | number, Map<object, () => void>>();
  const notify = {
    on(event: string | number, callback: () => void, target: object) {
      let targets = listeners.get(event);
      if (!targets) listeners.set(event, (targets = new Map()));
      targets.set(target, callback);
    },
    offByTargetName(event: string | number, target: object) {
      listeners.get(event)?.delete(target);
    },
  } satisfies NativeNotifications;
  const emit = (event: string | number) => {
    for (const callback of listeners.get(event)?.values() ?? []) callback();
  };
  return { notify, listeners, emit };
}
function rawSocket() {
  const closed = new Set<() => void>();
  const raw: NativeRawSocket = {
    readyState: 1,
    addEventListener(_event, callback) {
      closed.add(callback);
    },
    removeEventListener(_event, callback) {
      closed.delete(callback);
    },
  };
  return {
    raw,
    closed,
    close() {
      raw.readyState = 3;
      for (const callback of closed) callback();
    },
  };
}

test("browser helper contracts constrain native requests and preserve non-script response identities", () => {
  const adapters: ClientScriptAdapter[] = [
    hundred.adaptHundredCleanupResponse,
    holdem.adaptHoldemReplayResponse,
    adaptRoomUiResponse,
  ];
  for (const adapter of adapters) assert.equal(adapter("unrelated source"), "unrelated source");
  const source = { original: true };
  const unchanged: typeof source = adaptRoomUiResponse(source);
  assert.equal(unchanged, source);
  const verify = (socket: NativeRoomSocket, protocol: NativeUnregisterProtocol): void => {
    // @ts-expect-error Native message numbers are numeric.
    socket.send?.("6124");
    // @ts-expect-error Browser WebSocket readiness is numeric.
    socket._socket = { readyState: "OPEN" };
    // @ts-expect-error Unregister acknowledgments are native message numbers.
    protocol.Response.MB_UNREG_ROOMS_RES = "6225";
    // @ts-expect-error Script adaptation consumes text.
    holdem.adaptHoldemReplayResponse({ source: "text" });
  };
  void verify;
});

test("browser helper instances share the original pending unsubscribe and keeps replacement listeners on a new socket", async () => {
  const { notify, listeners, emit } = notifications(),
    first = rawSocket(),
    second = rawSocket(),
    sent: number[] = [];
  const socket: NativeRoomSocket = {
    _socket: first.raw,
    getRoomSocketIsOpen: () => true,
    send(message) {
      sent.push(message);
    },
  };
  const view: NativeUnregisterView = {},
    protocol = { Request: { MB_UNREG_ROOMS_REQ: 6124 }, Response: { MB_UNREG_ROOMS_RES: 6225 } };
  try {
    const pending = hundred.unregisterHundredRooms(
        view,
        notify,
        protocol,
        { roomSocket: socket },
        hundred.unavailableCleanupSocket,
      ),
      task = view.__gogameUnregister;
    assert.equal(
      hundred.unregisterHundredRooms(
        view,
        notify,
        protocol,
        { roomSocket: socket },
        hundred.unavailableCleanupSocket,
      ),
      pending,
    );
    assert.equal(view.__gogameUnregister, task);
    assert.deepEqual(sent, [6124]);
    socket._socket = second.raw;
    const replacement = hundred.unregisterHundredRooms(
      view,
      notify,
      protocol,
      { roomSocket: socket },
      hundred.unavailableCleanupSocket,
    );
    assert.notEqual(replacement, pending);
    assert.equal(await pending, 0);
    await Promise.resolve();
    assert.equal(listeners.get(6225)?.size, 1);
    assert.equal(first.closed.size, 0);
    assert.equal(second.closed.size, 1);
    emit(6225);
    assert.equal(await replacement, 0);
    await Promise.resolve();
    assert.deepEqual(sent, [6124, 6124]);
    assert.equal(listeners.get(6225)?.size, 0);
    assert.equal(second.closed.size, 0);
    assert.equal(view.__gogameUnregister, undefined);
  } finally {
    view.__gogameUnregister?.finish();
  }
});

test("browser helper instances retain the original primary-login waiter until its own socket closes", async () => {
  const { notify, listeners, emit } = notifications(),
    first = rawSocket(),
    second = rawSocket(),
    primary: NativeRoomSocket = { _socket: rawSocket().raw };
  const logins: unknown[][] = [],
    socket: NativeRoomSocket = {
      channel: 2,
      _socket: first.raw,
      sendLogin(...args) {
        logins.push(args);
      },
    };
  try {
    assert.equal(hundred.prepareSocketLogin(socket, [7, "old-token"], primary, false, notify), true);
    const pending = socket.__gogameDeferredLogin;
    assert.equal(hundred.prepareSocketLogin(socket, [8, "new-token"], primary, false, notify), true);
    assert.equal(socket.__gogameDeferredLogin, pending);
    emit("gogame:primary-login-ready");
    assert.deepEqual(logins, []);
    first.close();
    await Promise.resolve();
    assert.equal(socket.__gogameDeferredLogin, undefined);
    assert.equal(listeners.get("gogame:primary-login-ready")?.size, 0);
    socket._socket = second.raw;
    hundred.prepareSocketLogin(socket, [8, "new-token"], primary, false, notify);
    primary.__gogamePrimaryLoginReady = true;
    emit("gogame:primary-login-ready");
    emit("gogame:primary-login-ready");
    await Promise.resolve();
    assert.deepEqual(logins, [[8, "new-token"]]);
    assert.equal(socket.__gogameDeferredLogin, undefined);
    assert.equal(second.closed.size, 0);
    assert.equal(listeners.get("gogame:primary-login-ended")?.size, 0);
  } finally {
    socket.__gogameDeferredLogin?.cancel();
  }
});
