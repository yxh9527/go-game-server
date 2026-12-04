import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRoomEntry } from "../../game-server/src/session-control.ts";
import type {
  RoomEntryContext,
  RoomEntryRuntime,
  RoomEntrySession,
  RoomEntryTable,
  RoomEntryGame,
} from "../../game-server/src/room-entry-types.ts";
import type { MessageSocket } from "../../game-server/src/message-processing-types.ts";
import type { GameRuntime } from "../../shared/types.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
function fixture() {
  const table: RoomEntryTable = {
    roomId: 710000,
    roomType: 19,
    gameId: "holdem",
    agentId: 7,
    kind: "normal",
    phase: "idle",
    standby: true,
  };
  const session: RoomEntrySession = {
    userId: 42,
    agentId: 7,
    roomId: 700000,
    gameId: "holdem",
    wallet: 1000,
    authenticated: true,
    inRoom: false,
  };
  const tables = new Map<number, RoomEntryTable>([[table.roomId, table]]),
    events: { name: string; value?: unknown }[] = [],
    sent: { id: number; payload: unknown }[] = [];
  const runtime: RoomEntryRuntime = {
    registry: { getTable: (roomId) => tables.get(roomId!) || null },
  };
  const game: RoomEntryGame = {
    kind: "normal",
    onLeave: () => 0,
    onJoin: (ctx) => events.push({ name: "join", value: ctx }),
    onLoginRoom: (ctx) => events.push({ name: "login-room", value: ctx }),
    afterRound: () => {
      events.push({ name: "after" });
    },
  };
  const socket: MessageSocket = {
    readyState: 1,
    send() {},
    close() {
      this.readyState = 3;
    },
  };
  const context: RoomEntryContext = {
    runtime: runtime as unknown as GameRuntime,
    SEND,
    PUSH,
    gameOf: () => game,
    sessions: {
      async promote() {
        events.push({ name: "promote" });
      },
      async updateRoom() {
        events.push({ name: "update" });
        return true;
      },
    },
    ctxOf: (_socket, account, table, body) => ({
      runtime: runtime as unknown as GameRuntime,
      session: account,
      table,
      body: body as import("../../game-server/src/core/game-types.ts").GameContext["body"],
      send() {},
      io: { broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} },
    }),
    lifecycle: { isExpired: () => false },
    fair: { currentFairCode: () => null },
    cashWallet: {
      async checkCashEntry(account, table) {
        events.push({ name: "check", value: { account, table } });
        return null;
      },
    },
    playerPanel: {
      syncRoomBots() {
        events.push({ name: "bots" });
      },
    },
    pool: {
      expand() {
        events.push({ name: "expand" });
        return [];
      },
    },
    ensureTable: (id) => tables.get(id) || null,
    async expireRoom() {
      events.push({ name: "expire" });
    },
    async finishPendingJoin(account) {
      const task = account.roomJoinTask;
      try {
        await task;
      } finally {
        if (account.roomJoinTask === task) delete account.roomJoinTask;
      }
    },
    async finishPendingLeave(account) {
      events.push({ name: "finish-leave" });
      const task = account.leaveTask;
      try {
        await task;
      } finally {
        if (account.leaveTask === task) delete account.leaveTask;
      }
    },
    rejectSeatedExit: () => false,
    async leaveTable(_socket, account, table) {
      events.push({ name: "leave", value: table });
      delete account.roomLeave;
      account.inRoom = false;
    },
    sendLeaveResult() {
      events.push({ name: "leave-result" });
    },
    send: (_socket, id, payload) => sent.push({ id, payload }),
    pushPoint() {
      events.push({ name: "point" });
    },
    async persist() {
      events.push({ name: "persist" });
    },
    processTableMessage() {
      events.push({ name: "business" });
    },
  };
  const entry = createRoomEntry(context);
  return {
    table,
    session,
    tables,
    game,
    socket,
    context,
    entry,
    events,
    sent,
    request: (id: number, body: unknown = {}, current = () => true) =>
      entry.processRoomMessage(socket, id, body, session, current),
  };
}

test("entry contracts keep original room state and convert wire flags only at the existing join boundary", async () => {
  const f = fixture(),
    body = { roomId: "710000", roomType: "19", openHundredGame: "enabled", changeRoom: 1 },
    before = structuredClone(body);
  await f.request(SEND.SEND_JOIN_ROOM, body);
  assert.equal(f.session.roomId, 710000);
  assert.equal(f.session.gameId, "holdem");
  assert.equal(f.session.inRoom, true);
  assert.equal(f.session.hasJoined, true);
  assert.equal(f.session.openHundredGame, true);
  assert.equal(f.session.roomHydrating, true);
  assert.equal(f.table.standby, false);
  assert.equal(f.session.roomJoinTask, undefined);
  assert.deepEqual(body, before);
  assert.deepEqual(
    f.events.map((event) => event.name),
    ["promote", "check", "after", "join", "bots", "update", "expand", "point", "persist"],
  );
  assert.equal(
    (f.events.find((event) => event.name === "join")!.value as { session: unknown }).session,
    f.session,
  );
  const verify = () => {
    // @ts-expect-error Accepted room identities retain their numeric session contract.
    f.session.roomId = "710000";
    // @ts-expect-error In-flight joins remain asynchronous tasks.
    f.session.roomJoinTask = 42;
    // @ts-expect-error Entry wiring requires the actual cash entry check capability.
    createRoomEntry({ ...f.context, cashWallet: { checkCashEntry: 42 } });
  };
  void verify;
});

test("cash-entry refusal, absent/expired tables and lost lease preserve original replies and suppress later persistence", async () => {
  const missing = fixture();
  await missing.request(SEND.SEND_JOIN_ROOM, { roomId: 999999, roomType: 19 });
  assert.equal(missing.sent.at(-1)!.id, PUSH.ROOM_DISSMISS);
  assert.equal(
    missing.events.some((event) => event.name === "join"),
    false,
  );
  const cash = fixture(),
    failure = Error("carry belongs to another room");
  cash.context.cashWallet.checkCashEntry = async () => {
    throw failure;
  };
  await cash.request(SEND.SEND_JOIN_ROOM, { roomId: 710000, roomType: 19 });
  assert.deepEqual(cash.sent.at(-1), {
    id: 9999,
    payload: { msgCode: 0, errorMsg: failure.message },
  });
  assert.equal(cash.session.roomId, 700000);
  assert.equal(cash.session.roomJoinTask, undefined);
  const expired = fixture();
  expired.context.lifecycle.isExpired = () => true;
  await expired.request(SEND.SEND_JOIN_ROOM, { roomId: 710000, roomType: 19 });
  assert.equal(
    expired.events.some((event) => event.name === "expire"),
    true,
  );
  assert.equal(
    expired.events.some((event) => event.name === "join"),
    false,
  );
  assert.equal(expired.sent.at(-1)!.id, PUSH.ROOM_DISSMISS);
  const lease = fixture();
  lease.context.sessions.updateRoom = async () => false;
  await lease.request(SEND.SEND_JOIN_ROOM, { roomId: 710000, roomType: 19 });
  assert.equal(lease.session.superseded, true);
  assert.equal(lease.socket.readyState, 3);
  assert.equal(lease.sent.at(-1)!.id, PUSH.USER_LOGIN_KICKOUT);
  assert.equal(
    lease.events.some((event) => event.name === "persist"),
    false,
  );
  for (const mode of ["casino", "tournament"] as const) {
    const f = fixture();
    if (mode === "casino") {
      f.table.gameId = "blackjack";
      f.table.playMode = 1;
    } else f.table.roomType = 101;
    await f.request(SEND.SEND_JOIN_ROOM, { roomId: 710000, roomType: f.table.roomType });
    assert.equal(
      f.events.some((event) => event.name === "check"),
      false,
    );
  }
});

test("room readiness waits for cleanup and explicit exited-room receipts follow the original pending task and ledger paths", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred();
  f.session.roomId = 710000;
  f.session.inRoom = true;
  f.session.roomHydrating = true;
  f.game.afterRound = async () => {
    entered.resolve();
    await gate.promise;
  };
  let current = true;
  const pending = f.request(SEND.LOGIN_ROOM, {}, () => current);
  await entered.promise;
  assert.equal(f.session.roomHydrating, false);
  current = false;
  gate.resolve();
  await pending;
  assert.equal(
    f.events.some((event) => event.name === "login-room"),
    false,
  );
  const exit = fixture();
  exit.session.roomLeave = {
    table: exit.table,
    detached: true,
    credited: false,
    persisted: false,
    cash: 0,
  };
  await exit.request(SEND.SEND_LEVEL_OUT);
  assert.equal(exit.events.at(-1)!.name, "leave");
  assert.equal(exit.session.roomLeave, undefined);
  await exit.request(SEND.SEND_LEVEL_OUT);
  assert.equal(exit.events.at(-1)!.name, "leave-result");
  const tail = deferred();
  exit.session.leaveTask = tail.promise;
  const waiting = exit.request(SEND.SEND_LEVEL_OUT);
  await Promise.resolve();
  assert.equal(exit.events.at(-1)!.name, "finish-leave");
  tail.resolve();
  await waiting;
  assert.equal(exit.session.leaveTask, undefined);
  assert.equal(exit.events.filter((event) => event.name === "leave-result").length, 1);
  const source = fixture();
  source.session.inRoom = true;
  source.tables.set(700000, { ...source.table, roomId: 700000 });
  source.context.rejectSeatedExit = () => true;
  await createRoomEntry(source.context).processRoomMessage(
    source.socket,
    SEND.SEND_JOIN_ROOM,
    { roomId: 710000, roomType: 19 },
    source.session,
    () => true,
  );
  assert.equal(
    source.events.some((event) => event.name === "check"),
    false,
  );
  assert.equal(source.session.roomId, 700000);
});

test("real entry replacement waits for an older join without clearing newer tasks and new joins stop after session invalidation", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred(),
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/session-control.ts", import.meta.url)),
    ]);
  let checks = 0;
  f.context.cashWallet.checkCashEntry = async () => {
    if (++checks === 1) {
      entered.resolve();
      await gate.promise;
    }
    return null;
  };
  try {
    hot.write(0);
    const old = (await hot.load(0, 0)) as typeof import("../../game-server/src/session-control.ts"),
      first = old.createRoomEntry(f.context);
    const pending = first.processRoomMessage(
      f.socket,
      SEND.SEND_JOIN_ROOM,
      { roomId: 710000, roomType: 19 },
      f.session,
      () => true,
    );
    await entered.promise;
    const task = f.session.roomJoinTask;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      second = next.createRoomEntry(f.context);
    assert.notEqual(old.createRoomEntry, next.createRoomEntry);
    let current = true;
    const waiting = second.processRoomMessage(
      f.socket,
      SEND.SEND_JOIN_ROOM,
      { roomId: 710000, roomType: 19 },
      f.session,
      () => current,
    );
    await Promise.resolve();
    assert.equal(checks, 1);
    assert.equal(f.session.roomJoinTask, task);
    current = false;
    const newer = deferred();
    f.session.roomJoinTask = newer.promise;
    gate.resolve();
    await Promise.all([pending, waiting]);
    assert.equal(f.session.roomJoinTask, newer.promise);
    assert.equal(f.events.filter((event) => event.name === "join").length, 1);
    assert.equal(f.events.filter((event) => event.name === "persist").length, 1);
    assert.equal(checks, 1);
    newer.resolve();
    delete f.session.roomJoinTask;
  } finally {
    gate.resolve();
    hot.close();
  }
});
