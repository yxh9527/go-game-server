import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createTableMessages } from "../../game-server/src/session-control.ts";
import type {
  TableMessageContext,
  TableMessageRuntime,
  TableMessageTable,
  TableMessageSession,
  TableMessageGame,
} from "../../game-server/src/table-message-types.ts";
import type { MessageSocket } from "../../game-server/src/message-processing-types.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type { FairProof } from "../../game-server/src/core/fair-types.ts";
import { restoreSeatRequest } from "../../game-server/src/core/seat-view.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
function fixture() {
  const table: TableMessageTable = {
    roomId: 700000,
    roomType: 19,
    gameId: "holdem",
    agentId: 7,
    kind: "normal",
    phase: "playing",
    members: [{ uid: 42 }],
  };
  const session: TableMessageSession = {
    userId: 42,
    agentId: 7,
    roomId: 700000,
    gameId: "holdem",
    inRoom: true,
    authenticated: true,
    wallet: 1000,
  };
  const tables = new Map([[table.roomId, table]]),
    events: { name: string; value?: unknown }[] = [],
    sent: { id: number; payload: unknown }[] = [];
  const runtime: TableMessageRuntime = {
    env: "dev",
    registry: { getTable: (roomId) => tables.get(roomId!) || null },
  };
  const io = {
    broadcast(id: number, payload?: unknown) {
      events.push({ name: "broadcast", value: { id, payload } });
    },
    sendUser() {},
    send() {},
    forEachPlayer() {},
  };
  const game: TableMessageGame = {
    kind: "normal",
    onLeave: () => 0,
    onLoginRoom: (ctx) => events.push({ name: "login-room", value: ctx }),
    afterRound: () => {
      events.push({ name: "after" });
    },
    onMessage(ctx, id, request) {
      events.push({ name: "action", value: { ctx, id, request } });
      return false;
    },
  };
  const context: TableMessageContext = {
    runtime: runtime as unknown as GameRuntime,
    SEND,
    PUSH,
    gameOf: () => game,
    ctxOf: (_socket, session, table, body) => ({
      runtime: runtime as unknown as GameRuntime,
      io,
      session,
      table,
      body: body as import("../../game-server/src/core/game-types.ts").GameContext["body"],
      send() {},
    }),
    tableIo: () => io,
    lifecycle: { isExpired: () => false },
    fair: {
      async flushFairProof() {
        events.push({ name: "proof" });
      },
    },
    cashWallet: {
      guardCashTable() {
        events.push({ name: "guard" });
      },
    },
    playerPanel: {
      async profile() {
        throw Object.assign(Error("profile denied"), { status: 403 });
      },
      async quota() {
        return 20;
      },
      async remark() {
        return { targetUid: 43 };
      },
      async gift() {
        return {
          remaining: 19,
          message: { sendUid: 42, type: 5, content: { toId: 43, propId: 1 } },
        };
      },
    },
    seatView: { restoreSeatRequest },
    pool: {
      expand() {
        events.push({ name: "expand" });
        return [];
      },
    },
    async expireRoom() {
      events.push({ name: "expire" });
    },
    rejectSeatedExit: () => false,
    async leaveTable() {
      events.push({ name: "leave" });
    },
    send: (_socket, id, payload) => sent.push({ id, payload }),
    pushPoint() {
      events.push({ name: "point" });
    },
    sendWalletPoint() {
      events.push({ name: "wallet" });
    },
    async persist() {
      events.push({ name: "persist" });
    },
  };
  const socket: MessageSocket = { readyState: 1, send() {} },
    messages = createTableMessages(context);
  return {
    table,
    session,
    tables,
    runtime,
    context,
    game,
    socket,
    messages,
    events,
    sent,
    request: (id: number, payload: unknown = {}, current = () => true) =>
      messages.processTableMessage(socket, id, payload, session, current),
  };
}

test("table contracts retain room ownership while missing, exited, faulty and paused rooms stop before game work", async () => {
  const f = fixture();
  f.tables.clear();
  await f.request(SEND.SEARCH_MY_POINT);
  assert.equal(f.events.length, 0);
  f.tables.set(f.table.roomId, f.table);
  f.session.inRoom = false;
  await f.request(SEND.SEARCH_MY_POINT);
  assert.equal(f.events.length, 0);
  f.session.inRoom = true;
  f.table.mtt = { fault: { message: "voiding" } };
  await f.request(SEND.SEARCH_MY_POINT);
  assert.equal((f.sent.at(-1)!.payload as { msgCode: number }).msgCode, 503);
  assert.equal(f.events.length, 0);
  delete f.table.mtt;
  const proof: FairProof = {
    gameRoomId: 700000,
    roomType: 19,
    currentInning: 1,
    createdAt: Date.now(),
    finishedAt: 0,
    holeEnd: 0,
    isHoldem: true,
    holeCount: 0,
    playerIds: [],
    viewers: new Set(),
    revealed: new Set(),
    boardCount: 0,
    pokerList: [],
    notarizationCode: "proof",
  };
  f.runtime.env = "prod";
  f.table.fairPersistence = { pending: new Map([[1, proof]]), messages: [], bytes: 0, task: null };
  await f.request(SEND.SEARCH_MY_POINT);
  assert.deepEqual(
    f.events.map((event) => event.name),
    ["proof"],
  );
  delete f.table.fairPersistence;
  const failure = Error("cash pending");
  f.context.cashWallet.guardCashTable = () => {
    throw failure;
  };
  await f.request(SEND.SEARCH_MY_POINT);
  assert.deepEqual(f.sent.at(-1), { id: 9999, payload: { msgCode: 0, errorMsg: failure.message } });
  await f.request(SEND.SEND_LEVEL_OUT);
  assert.equal(f.events.at(-1)!.name, "leave");
  assert.equal(
    f.events.some((event) => event.name === "action"),
    false,
  );
  const verify = () => {
    // @ts-expect-error Table members retain original numeric player IDs.
    f.table.members = [{ uid: "42" }];
    // @ts-expect-error Game message capabilities cannot be replaced with an untyped placeholder.
    createTableMessages({ ...f.context, gameOf: () => ({ ...f.game, onMessage: 42 }) });
  };
  void verify;
});

test("panel messages retain private replies, gift broadcast shape and original provider error status without entering game hooks", async () => {
  const f = fixture();
  await f.request(SEND.USER_INFO, { uid: "43" });
  assert.deepEqual(f.sent.at(-1), {
    id: 9999,
    payload: { msgCode: 403, errorMsg: "profile denied" },
  });
  await f.request(SEND.USER_EMO);
  assert.deepEqual(f.sent.at(-1), { id: PUSH.USER_EMO, payload: 20 });
  const note = { targetId: "43", remark: "private" };
  let received: unknown;
  f.context.playerPanel.remark = async (_session, _table, payload) => {
    received = payload;
    return { targetUid: 43 };
  };
  await f.request(SEND.SEND_IM_USERREMARK, note);
  assert.equal(received, note);
  assert.deepEqual(f.sent.at(-1), { id: PUSH.IM_USERREMARK_REQ, payload: { targetUid: 43 } });
  await f.request(SEND.SEND_USER_CHAT, { type: 5, content: { toId: 43, propId: 1 } });
  assert.deepEqual(f.events.at(-1), {
    name: "broadcast",
    value: {
      id: PUSH.USER_CHAT,
      payload: { sendUid: 42, type: 5, content: { toId: 43, propId: 1 } },
    },
  });
  assert.deepEqual(f.sent.at(-1), { id: PUSH.USER_EMO, payload: 19 });
  assert.equal(
    f.events.some((event) => event.name === "after" || event.name === "action"),
    false,
  );
});

test("native command routing preserves coordinate copies, post-action order and the original point/persistence branches", async () => {
  const f = fixture();
  f.table.gameId = "zjh";
  Object.assign(f.table, { roomRules: { maxPeople: 7 } });
  Object.assign(f.session, { seatView: { key: "7/zjh/700000", offset: 2 } });
  const shared = { uninterpreted: true },
    payload = { position: 0, shared };
  f.game.onMessage = (ctx, id, request) => {
    f.events.push({ name: "action", value: { ctx, id, request } });
    return true;
  };
  await f.request(5003, payload);
  const action = f.events.find((event) => event.name === "action")!.value as {
    ctx: { table: unknown };
    request: { position: number; shared: unknown };
  };
  assert.equal(action.ctx.table, f.table);
  assert.equal(action.request.position, 2);
  assert.equal(action.request.shared, shared);
  assert.equal(payload.position, 0);
  assert.deepEqual(
    f.events.map((event) => event.name),
    ["guard", "after", "action", "after", "expand"],
  );
  f.game.onMessage = () => {
    f.table.members = [];
    return true;
  };
  await f.request(SEND.SEND_NEXT_ROUND_STANDUP);
  assert.deepEqual(
    f.events.slice(-2).map((event) => event.name),
    ["point", "persist"],
  );
  const slots = fixture();
  slots.table.kind = "slots";
  slots.game.kind = "slots";
  slots.session.roomHydrating = true;
  slots.game.onMessage = () => true;
  await slots.request(SEND.GGL_STATE);
  assert.equal(slots.session.roomHydrating, false);
  await slots.request(SEND.GGL_BUY);
  assert.equal(slots.events.at(-1)!.name, "wallet");
  assert.equal(
    slots.events.some((event) => event.name === "persist"),
    false,
  );
  await f.request(SEND.SEND_GAME_SETTING, { type: "3" });
  assert.deepEqual(f.sent.at(-1), {
    id: PUSH.DZPK_PUSH_GAME_SETTING,
    payload: { result: true, type: 3 },
  });
  assert.equal(f.events.at(-1)!.name, "login-room");
  await f.request(SEND.COMMON_SWITCH_REQ, { opType: "2", setType: "4" });
  assert.deepEqual(f.sent.at(-1)!.payload, {
    quickChangeState: false,
    globalQuickChangeClose: false,
    opType: 2,
    setType: 4,
    openType: 0,
  });
});

test("awaited cleanup checks the original session before dispatch and action rejection keeps its original failure without follow-up work", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred();
  let current = true;
  f.game.afterRound = async () => {
    entered.resolve();
    await gate.promise;
  };
  const pending = f.request(SEND.SEARCH_MY_POINT, {}, () => current);
  await entered.promise;
  current = false;
  gate.resolve();
  await pending;
  assert.equal(
    f.events.some((event) => event.name === "point" || event.name === "action"),
    false,
  );
  const expired = fixture();
  expired.table.phase = "idle";
  expired.context.lifecycle.isExpired = () => true;
  await expired.request(SEND.SEND_LEVEL_OUT);
  assert.equal(expired.events.at(-1)!.name, "expire");
  assert.equal(
    expired.events.some((event) => event.name === "leave"),
    false,
  );
  const failed = fixture(),
    failure = Error("original action failed");
  failed.game.onMessage = async () => {
    throw failure;
  };
  await assert.rejects(failed.request(5003), (error) => error === failure);
  assert.deepEqual(
    failed.events.map((event) => event.name),
    ["guard", "after"],
  );
});

test("actual table dispatcher replacement preserves old in-flight game hooks and the same resident table/session", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred(),
    versions: string[] = [],
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/session-control.ts", import.meta.url)),
    ]);
  let rounds = 0;
  f.game.afterRound = () => {
    if (++rounds === 1) {
      entered.resolve();
      return gate.promise;
    }
  };
  f.game.onMessage = () => {
    versions.push("old");
    return false;
  };
  try {
    hot.write(0);
    const old = (await hot.load(0, 0)) as typeof import("../../game-server/src/session-control.ts"),
      first = old.createTableMessages(f.context);
    const pending = first.processTableMessage(f.socket, 5003, {}, f.session, () => true);
    await entered.promise;
    hot.write(1);
    const next = (await hot.load(0, 1)) as typeof old,
      replacement = {
        ...f.game,
        afterRound() {},
        onMessage() {
          versions.push("new");
          return false;
        },
      };
    const second = next.createTableMessages({ ...f.context, gameOf: () => replacement });
    assert.notEqual(old.createTableMessages, next.createTableMessages);
    await second.processTableMessage(f.socket, 5003, {}, f.session, () => true);
    gate.resolve();
    await pending;
    assert.deepEqual(versions, ["new", "old"]);
    assert.equal(f.tables.get(700000), f.table);
    assert.equal(f.session.roomId, 700000);
    assert.equal(f.session.wallet, 1000);
  } finally {
    gate.resolve();
    hot.close();
  }
});
