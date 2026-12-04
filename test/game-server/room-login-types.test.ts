import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRoomLogin, createSessionControl } from "../../game-server/src/session-control.ts";
import type {
  RoomLoginRuntime,
  RoomLoginContext,
  RoomLoginSession,
} from "../../game-server/src/room-login-types.ts";
import type {
  ControlRuntime,
  ControlSocket,
  ControlSession,
} from "../../game-server/src/session-control-types.ts";
import type { GameRuntime } from "../../shared/types.ts";
import { findConfig } from "../../game-server/src/registry.ts";
import { PUSH } from "../../game-server/src/messages.ts";
import * as routing from "../../shared/game-server-routing.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
function fixture() {
  const peers = new Map<ControlSocket, ControlSession>(),
    frames: { socket: ControlSocket; id: number; payload: unknown }[] = [],
    errors: unknown[][] = [],
    events: { name: string; value?: unknown }[] = [];
  let activeTable: { roomType: number } | null = null;
  const owner: RoomLoginRuntime & ControlRuntime = {
    config: {},
    configs: [{ room_type: 19, game_room_config_id: 70, state: 1 }],
    findConfig,
    gateway: {
      validateToken: async (token) => token !== "invalid",
      getLoginData: async () => ({
        agentId: "7",
        clubId: "8",
        topAgentId: "9",
        userName: 123,
        icon: 0,
        userIcon: 99,
        currency: { symbol: "USD" },
      }),
    },
    wallet: {
      load(session) {
        events.push({ name: "load", value: session });
        session.wallet = 1000;
      },
      deliver: (work) => work(),
    },
    registry: {
      sessions: peers,
      getTable: () => activeTable,
      bind(ws, session) {
        peers.set(ws, session);
      },
      session: (ws) => peers.get(ws) || null,
    },
    log: { error: (...values) => errors.push(values), info() {} },
  };
  const runtime = owner as unknown as GameRuntime,
    send: RoomLoginContext["send"] = (socket, id, payload) => frames.push({ socket, id, payload });
  const sessions = createSessionControl(runtime, {
    send,
    close: (socket) => peers.delete(socket),
    kickId: PUSH.USER_LOGIN_KICKOUT,
  });
  const context: RoomLoginContext = {
    runtime,
    sessions,
    gameOf: (type) => (type === 19 ? { kind: "normal" } : type === 50 ? { kind: "hundred" } : null),
    hundredOwner: async (agentId) => {
      events.push({ name: "owner", value: agentId });
      return routing.gameServerSlot({});
    },
    assertHundredAgentOwner: routing.assertHundredAgentOwner,
    gameServerForRoom: routing.gameServerForRoom,
    gameServerSlot: routing.gameServerSlot,
    PUSH,
    send,
  };
  function socket() {
    return {
      readyState: 1,
      close() {
        this.readyState = 3;
      },
    };
  }
  return {
    owner,
    runtime,
    peers,
    frames,
    errors,
    events,
    sessions,
    context,
    socket,
    login: createRoomLogin(context),
    table(value: { roomType: number } | null) {
      activeTable = value;
    },
  };
}
const request = { userId: "42", userToken: "credential", deviceId: "device", roomId: "700000" };
function lastReply(f: ReturnType<typeof fixture>) {
  return f.frames.filter((frame) => frame.id === PUSH.ROOM_LOGIN).at(-1)?.payload as
    { opType: number; clubId: number; roomId?: number; openHundredGame?: boolean } | undefined;
}

test("login contracts retain unknown request fields and project original profile values into one accepted owner session", async () => {
  const f = fixture(),
    socket = f.socket();
  await f.login.login(socket, { ...request, clubId: "11", openHundredGame: "yes" });
  const session = f.peers.get(socket) as RoomLoginSession;
  assert.ok(session);
  assert.equal(session.userId, 42);
  assert.equal(session.roomId, 700000);
  assert.equal(session.agentId, 7);
  assert.equal(session.clubId, 11);
  assert.equal(session.topAgentId, 9);
  assert.equal(session.name, "123");
  assert.equal(session.icon, 0);
  assert.equal(session.currency, "USD");
  assert.equal(session.wallet, 1000);
  assert.equal(session.roomType, 19);
  assert.equal(session.authenticated, true);
  assert.equal(session.inRoom, false);
  assert.equal(session.hasJoined, false);
  assert.notEqual(session.loginId, session.socketId);
  assert.match(session.loginId, /^[0-9a-f-]{36}$/);
  assert.equal(lastReply(f)!.opType, 0);
  assert.equal(lastReply(f)!.openHundredGame, true);
  const reads = f.events.length,
    frames = f.frames.length;
  assert.equal(f.login.login(socket, { ...request, userId: 99 }, session), undefined);
  assert.equal(f.events.length, reads);
  assert.equal(f.frames.length, frames);
  assert.equal(f.peers.get(socket), session);
  const verify = () => {
    // @ts-expect-error The accepted room identity remains numeric.
    session.roomId = "700000";
    // @ts-expect-error Profile icons remain unknown until their actual consumer interprets them.
    const icon: number = session.icon;
    void icon;
    // @ts-expect-error Login processing requires the original session-controller capabilities.
    createRoomLogin({ ...f.context, sessions: { accept: 42 } });
  };
  void verify;
});

test("invalid identity, rejected token and failed wallet preserve failure replies without evicting a successful login", async () => {
  const f = fixture(),
    main = f.socket();
  await f.login.login(main, request);
  const accepted = f.peers.get(main),
    count = f.events.filter((event) => event.name === "load").length;
  for (const userId of [0, -1, 1.5, "broken"]) {
    const socket = f.socket();
    await f.login.login(socket, { ...request, userId });
    assert.equal(lastReply(f)!.opType, -1);
    assert.equal(f.peers.has(socket), false);
  }
  const rejected = f.socket();
  await f.login.login(rejected, { ...request, userToken: "invalid" });
  assert.equal(lastReply(f)!.opType, -1);
  assert.equal(f.events.filter((event) => event.name === "load").length, count);
  const failure = Error("wallet unavailable");
  f.owner.wallet.load = () => {
    throw failure;
  };
  const failing = f.socket();
  await f.login.login(failing, request);
  assert.equal(lastReply(f)!.opType, -1);
  assert.equal(f.peers.has(failing), false);
  assert.equal(f.peers.get(main), accepted);
  assert.equal(f.errors.at(-1)![1], failure.message);
  const fallback = fixture();
  fallback.owner.gateway!.getLoginData = async () => ({
    agentId: 7,
    currency: "EUR",
    userIcon: "native-avatar",
  });
  const socket = fallback.socket();
  await fallback.login.login(socket, request);
  const session = fallback.peers.get(socket) as RoomLoginSession;
  assert.equal(session.currency, "CNY");
  assert.equal(session.name, "42");
  assert.equal(session.clubId, 7);
  assert.equal(session.icon, "native-avatar");
  assert.equal(f.sessions.socketState(failing).loginTask, undefined);
});

test("directory room admission, tournament exception and auxiliary owner checks retain their original login boundaries", async () => {
  const f = fixture();
  f.owner.config = { game_server_directory: true };
  let socket = f.socket();
  await f.login.login(socket, request);
  assert.equal(lastReply(f)!.opType, -1);
  assert.equal(f.peers.has(socket), false);
  f.table({ roomType: 19 });
  socket = f.socket();
  await f.login.login(socket, request);
  assert.equal(lastReply(f)!.opType, 0);
  assert.ok(f.peers.has(socket));
  const tournament = fixture();
  tournament.owner.config = { game_server_directory: true };
  tournament.table({ roomType: 101 });
  const competition = tournament.socket();
  await tournament.login.login(competition, request);
  assert.equal(lastReply(tournament)!.opType, 0);
  assert.equal((tournament.peers.get(competition) as RoomLoginSession).roomType, undefined);
  const auxiliary = fixture();
  let attempts = 0;
  const original = auxiliary.context.sessions.beginAttempt;
  auxiliary.context.sessions.beginAttempt = async (...args) => {
    attempts++;
    return original(...args);
  };
  auxiliary.context.assertHundredAgentOwner = () => {
    throw new Error("other hundred owner");
  };
  const login = createRoomLogin(auxiliary.context),
    peer = auxiliary.socket();
  await login.login(peer, { ...request, auxiliaryOnly: true });
  assert.equal(attempts, 0);
  assert.equal(
    auxiliary.events.some((event) => event.name === "owner"),
    true,
  );
  assert.equal(lastReply(auxiliary)!.opType, -1);
  assert.equal(auxiliary.peers.size, 0);
  const wrong = fixture();
  wrong.owner.config = {
    game_servers: [
      { id: "one", slot: 0, address: "127.0.0.1:1000" },
      { id: "two", slot: 1, address: "127.0.0.1:1001" },
    ],
    game_server_instance_id: "one",
  };
  wrong.table({ roomType: 19 });
  const factory = createRoomLogin({
    ...wrong.context,
    gameServerForRoom: () => ({ id: "two", slot: 1, address: "127.0.0.1:1001" }),
  });
  await factory.login(wrong.socket(), request);
  assert.equal(lastReply(wrong)!.opType, -1);
  assert.equal(wrong.peers.size, 0);
});

test("actual login replacement shares pending work and session ordering rejects an older late login", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred(),
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/session-control.ts", import.meta.url)),
    ]);
  let reads = 0;
  f.owner.gateway!.getLoginData = async () => {
    reads++;
    return { agentId: 7, userName: "original" };
  };
  f.owner.gateway!.validateToken = async (token) => {
    if (token === "slow") {
      entered.resolve();
      await gate.promise;
    }
    return true;
  };
  try {
    hot.write(0);
    const old = (await hot.load(0, 0)) as typeof import("../../game-server/src/session-control.ts"),
      before = old.createRoomLogin(f.context),
      slow = f.socket(),
      pending = before.login(slow, { ...request, userToken: "slow" });
    await entered.promise;
    const state = f.owner.sessionControl,
      task = f.sessions.socketState(slow).loginTask;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      after = next.createRoomLogin(f.context);
    assert.notEqual(old.createRoomLogin, next.createRoomLogin);
    assert.equal(after.login(slow, request), task);
    assert.equal(reads, 0);
    const current = f.socket();
    await after.login(current, request);
    const winner = f.peers.get(current);
    assert.ok(winner);
    gate.resolve();
    await pending;
    assert.equal(f.peers.get(current), winner);
    assert.equal(f.peers.has(slow), false);
    assert.equal(slow.readyState, 3);
    assert.equal(f.owner.sessionControl, state);
    assert.equal(
      f.frames.filter((frame) => frame.socket === slow && frame.id === PUSH.ROOM_LOGIN).length,
      0,
    );
    assert.equal(reads, 2);
    const closed = f.socket();
    f.sessions.socketState(closed).closed = true;
    const prior = f.frames.length;
    await after.login(closed, request);
    assert.equal(f.frames.length, prior);
  } finally {
    gate.resolve();
    hot.close();
  }
});
