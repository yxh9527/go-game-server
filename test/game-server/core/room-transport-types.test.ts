import assert from "node:assert/strict";
import test from "node:test";
import { createRoomTransport } from "../../../game-server/src/core/room/transport";
import holdemConfig from "../../../game-server/src/games/holdem/config";
import type {
  RoomTransportContext,
  RoomTransportRuntime,
  RoomTransportTable,
  RoomTransportSession,
  RoomTransportSocket,
} from "../../../game-server/src/core/room/types";
import type { FairProof } from "../../../game-server/src/core/fair/types";
import { PUSH } from "../../../game-server/src/messages";
import { encodeFrame, decodeFrame } from "../../../game-server/src/codec";
import { projectPlayerNotes } from "../../../shared/player-panel";
import * as roomTransportModule from "../../../game-server/src/core/room/transport";

function fixture(kind: RoomTransportTable["kind"] = "normal") {
  const table: RoomTransportTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind,
    config: kind === "normal" ? holdemConfig : undefined,
    members: [{ uid: 42 }],
  };
  let registered: RoomTransportTable | null = table;
  const sessions = new Map<RoomTransportSocket, RoomTransportSession>(),
    delivered: { socket: RoomTransportSocket; id: number; payload: unknown }[] = [];
  const runtime: RoomTransportRuntime = {
    env: "dev",
    configs: [],
    registry: { sessions, session: (ws) => sessions.get(ws) || null, getTable: () => registered },
    wallet: {},
  };
  const context: RoomTransportContext = {
    runtime,
    PUSH,
    codec: { encodeFrame },
    seatView: {
      projectSeatMessage: (_table, _session, _id, payload) => payload,
      needsSeatViewRefresh: () => false,
    },
    fair: { deliverAfterFairProof: (_table, _ws, _frame, send) => send() },
    hundredContexts: () => [1],
    projectPlayerNotes,
  };
  function peer(patch: Partial<RoomTransportSession> = {}) {
    const session: RoomTransportSession = {
      userId: 42,
      agentId: 7,
      roomId: table.roomId,
      gameId: table.gameId,
      inRoom: true,
      authenticated: true,
      wallet: 100,
      ...patch,
    };
    const socket: RoomTransportSocket = {
      readyState: 1,
      send(raw) {
        const frame = decodeFrame(raw)!;
        delivered.push({ socket, id: frame.msgid, payload: frame.payload });
      },
    };
    sessions.set(socket, session);
    return { socket, session };
  }
  return {
    table,
    runtime,
    context,
    sessions,
    delivered,
    peer,
    replace(table: RoomTransportTable | null) {
      registered = table;
    },
  };
}

test("room IO forwards the existing service logger without creating a room logger", () => {
  const f = fixture();
  const events: unknown[][] = [];
  const logger = { error: (...args: unknown[]) => events.push(args) };
  f.runtime.log = logger;
  const io = createRoomTransport(f.context).tableIo(f.table);
  assert.equal(io.log, logger);
  const error = new Error("INSUFFICIENT_POOL");
  io.log!.error("PrePay failed", error);
  assert.deepEqual(events, [["PrePay failed", error]]);
});

test("transport contracts keep unknown payloads and hydration acknowledgements, notes and host configuration retain original projection behavior", () => {
  const f = fixture(),
    transport = createRoomTransport(f.context),
    peer = f.peer({ roomHydrating: true });
  transport.send(peer.socket, PUSH.ROOM_INFO, { memberList: [] });
  assert.equal(f.delivered.length, 0);
  transport.send(peer.socket, PUSH.ROOM_LOGIN, { opType: 0 });
  assert.equal(f.delivered.length, 1);
  peer.session.roomHydrating = false;
  peer.session.playerPanelNotes = new Map([[42, { remarkName: "local note" }]]);
  const original = {
    memberList: [{ uid: 42, userName: "original", userInfo: { uid: 42, name: "original" } }],
  };
  transport.send(peer.socket, PUSH.ROOM_INFO, original);
  const note = f.delivered.at(-1)!.payload as { memberList: { userName: string }[] };
  assert.equal(note.memberList[0].userName, "local note");
  assert.equal(original.memberList[0].userName, "original");
  f.runtime.configs = [{ state: 1, room_type: 50 }];
  peer.session.openHundredGame = 1;
  const configuration = { roomType: 19, conf: { kept: true } };
  transport.send(peer.socket, PUSH.ROOM_TYPE_RESULT, configuration);
  assert.deepEqual(f.delivered.at(-1)!.payload, {
    roomType: 19,
    conf: { kept: true, hundredSwitch: true },
    openHundredGame: true,
  });
  assert.deepEqual(configuration, { roomType: 19, conf: { kept: true } });
  f.table.roomType = 101;
  transport.send(peer.socket, PUSH.ROOM_TYPE_RESULT, { roomType: 101, conf: { roomType: 19 } });
  assert.deepEqual(f.delivered.at(-1)!.payload, { roomType: 101, conf: { roomType: 19 } });
  const verify = () => {
    // @ts-expect-error Message IDs are original numeric protocol identifiers.
    transport.send(peer.socket, "2206", {});
    // @ts-expect-error Delivery requires the original socket send capability.
    transport.send({ readyState: 1 }, 2206, {});
  };
  void verify;
});

test("room broadcast and private action options only reach active same-agent members of the original room", () => {
  const f = fixture(),
    transport = createRoomTransport(f.context),
    own = f.peer(),
    observer = f.peer({ userId: 43 }),
    outsiders = [
      f.peer({ agentId: 8 }),
      f.peer({ roomId: 700001 }),
      f.peer({ gameId: "zjh" }),
      f.peer({ superseded: true }),
      f.peer({ authenticated: false }),
      f.peer({ inRoom: false }),
    ],
    io = transport.tableIo(f.table);
  io.broadcast(PUSH.ROOM_INFO, { roomId: 700000 });
  assert.deepEqual(
    f.delivered.map((row) => row.socket),
    [own.socket, observer.socket],
  );
  f.delivered.length = 0;
  io.broadcast(PUSH.DZPK_OPERATION_PUSH, { private: true });
  io.sendUser(43, PUSH.DZPK_OPERATION_PUSH, { private: true });
  transport.send(observer.socket, PUSH.DZPK_OPERATION_PUSH, { private: true });
  f.replace({ ...f.table, members: [{ uid: 43 }] });
  io.sendUser(43, PUSH.DZPK_OPERATION_PUSH, { private: true });
  f.replace(f.table);
  assert.equal(f.delivered.length, 0);
  io.sendUser(42, PUSH.DZPK_OPERATION_PUSH, { private: true });
  assert.equal(f.delivered.length, 1);
  assert.equal(f.delivered[0].socket, own.socket);
  assert.equal(io.sessionFor(42), own.session);
  const visited: RoomTransportSession[] = [];
  io.forEachPlayer((session) => visited.push(session));
  assert.deepEqual(visited, [own.session, observer.session]);
  assert.equal(own.session.ws, own.socket);
  assert.ok(outsiders.every((peer) => peer.session.ws === undefined));
});

test("hundred selected pushes and independent panel contexts retain their original scope and raw numeric balance notification", () => {
  const f = fixture("hundred");
  Object.assign(f.table, { roomType: 58, gameId: "baccarat" });
  const chosen = f.peer({
      hundredInRoom: true,
      hundredRoomId: 700000,
      hundredGameId: "baccarat",
      hundredRoomIds: new Set([700000]),
    }),
    other = f.peer({
      userId: 43,
      hundredInRoom: true,
      hundredRoomId: 700001,
      hundredGameId: "baccarat",
      hundredRoomIds: new Set([700000, 700001]),
    }),
    foreign = f.peer({
      agentId: 8,
      hundredInRoom: true,
      hundredRoomId: 700000,
      hundredGameId: "baccarat",
      hundredRoomIds: new Set([700000]),
    });
  const contexts = [1];
  f.context.hundredContexts = () => contexts.slice();
  const transport = createRoomTransport(f.context),
    io = transport.tableIo(f.table);
  io.broadcast(PUSH.GAME_STATE, { state: 2 });
  assert.deepEqual(
    f.delivered.map((row) => row.socket),
    [chosen.socket],
  );
  f.delivered.length = 0;
  io.broadcast(PUSH.MB_SNC_ROOM_STATE, { state: 2 });
  assert.deepEqual(
    f.delivered.map((row) => [row.socket, (row.payload as { customData: number }).customData]),
    [
      [chosen.socket, 1],
      [chosen.socket, 2],
      [other.socket, 1],
    ],
  );
  assert.deepEqual(contexts, [1]);
  f.delivered.length = 0;
  io.sendUser(43, PUSH.MB_ROOM_BET_SETTLE, { win: 5 });
  assert.deepEqual(
    f.delivered.map((row) => row.id),
    [PUSH.MB_ROOM_BET_SETTLE, PUSH.GAME_POINT_UPDATE],
  );
  assert.equal(f.delivered[1].payload, 100);
  assert.ok(f.delivered.every((row) => row.socket === other.socket));
  assert.ok(f.delivered.every((row) => row.socket !== foreign.socket));
});

test("phase animation pushes bypass fair-proof hold so settle and shuffle stay in order", () => {
  const f = fixture("hundred");
  f.table.gameId = "dragon-tiger";
  f.table.roomType = 59;
  f.table.kind = "hundred";
  const peer = f.peer({
    hundredInRoom: true,
    hundredRoomId: f.table.roomId,
    hundredGameId: f.table.gameId,
  });
  const held: (() => void)[] = [];
  f.table.fairPersistence = {
    pending: new Map([[1, {} as FairProof]]),
    messages: [],
    bytes: 0,
    task: null,
  };
  f.context.fair.deliverAfterFairProof = (_table, _ws, _frame, send) => {
    held.push(send);
  };
  const transport = createRoomTransport(f.context);
  const io = transport.tableIo(f.table);
  io.broadcast(PUSH.GAME_STATE, { state: 6, roomId: f.table.roomId });
  io.broadcast(PUSH.SHUFFLING_POKERS, { roomId: f.table.roomId, cardColor: 1 });
  io.broadcast(PUSH.MB_SNC_ROOM_STATE, { roomId: f.table.roomId, customData: 2 });
  assert.ok(
    f.delivered.some((row) => row.id === PUSH.GAME_STATE),
    "GAME_STATE must send while fair pending",
  );
  assert.ok(
    f.delivered.some((row) => row.id === PUSH.SHUFFLING_POKERS),
    "SHUFFLING_POKERS must send while fair pending",
  );
  assert.equal(
    f.delivered.some((row) => row.id === PUSH.MB_SNC_ROOM_STATE),
    false,
    "MB_SNC_ROOM_STATE still waits on fair proof",
  );
  assert.ok(held.length >= 1, "multi-room snapshot contexts stay queued");
  for (const release of held) release();
  assert.ok(f.delivered.some((row) => row.id === PUSH.MB_SNC_ROOM_STATE));
  void peer;
});

test("real transport replacement retains old encoded delivery and drops held frames after socket rebinding or table replacement", async () => {
  const f = fixture(),
    peer = f.peer(),
    held: (() => void)[] = [];
  f.table.fairPersistence = {
    pending: new Map([[1, {} as FairProof]]),
    messages: [],
    bytes: 0,
    task: null,
  };
  f.context.fair.deliverAfterFairProof = (_table, _ws, _frame, send) => {
    held.push(send);
  };
  {
    const first = roomTransportModule.createRoomTransport(f.context);
    first.send(peer.socket, 9999, { version: "old" });
    const next = roomTransportModule.createRoomTransport(f.context);
    next.send(peer.socket, 9999, { version: "new" });
    assert.equal(f.delivered.length, 0);
    held.shift()!();
    held.shift()!();
    assert.deepEqual(
      f.delivered.map((row) => row.payload),
      [{ version: "old" }, { version: "new" }],
    );
    next.send(peer.socket, 9999, { stale: "session" });
    f.sessions.set(peer.socket, { ...peer.session });
    held.shift()!();
    assert.equal(f.delivered.length, 2);
    f.sessions.set(peer.socket, peer.session);
    first.send(peer.socket, 9999, { stale: "table" });
    f.replace({ ...f.table });
    held.shift()!();
    assert.equal(f.delivered.length, 2);
    assert.equal(f.sessions.get(peer.socket), peer.session);
  }
});
