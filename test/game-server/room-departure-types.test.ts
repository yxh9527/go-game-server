import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRoomDeparture } from "../../game-server/src/session-control.ts";
import type {
  DepartureSession,
  DepartureTable,
  DepartureRuntime,
  DepartureGame,
  RoomDepartureContext,
} from "../../game-server/src/room-departure-types.ts";
import type { ControlSocket } from "../../game-server/src/session-control-types.ts";
import { PUSH } from "../../game-server/src/messages.ts";
import { historyFixture } from "../fixtures/hot-history.mts";

function deferred() {
  let resolve!: (value?: unknown) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<unknown>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function fixture(kind: DepartureTable["kind"] = "normal", roomType = 19) {
  const ws: ControlSocket = { readyState: 1 },
    table: DepartureTable = { roomId: 700000, roomType, gameId: "holdem", kind },
    session: DepartureSession = {
      userId: 42,
      agentId: 7,
      roomId: table.roomId,
      gameId: "holdem",
      inRoom: true,
      wallet: 100,
    };
  const events: { name: string; value?: unknown }[] = [],
    errors: unknown[][] = [];
  let bound = true;
  const runtime: DepartureRuntime = {
    registry: {
      session: () => (bound ? session : null),
      drop() {
        bound = false;
        events.push({ name: "drop" });
      },
      getTable: () => table,
    },
    wallet: {
      credit(account, amount, meta) {
        events.push({ name: "credit", value: meta.operation });
        account.wallet! += amount;
        return { ok: true };
      },
      persist() {
        events.push({ name: "persist" });
      },
    },
    log: { error: (...values) => errors.push(values) },
  };
  const game: DepartureGame = {
    beforeLeave() {
      events.push({ name: "before" });
    },
    afterRound() {
      events.push({ name: "after" });
    },
    onLeave() {
      events.push({ name: "leave" });
      return 25;
    },
  };
  const context: RoomDepartureContext = {
    runtime,
    PUSH,
    sessions: {
      updateRoom() {
        events.push({ name: "update" });
      },
      release() {
        events.push({ name: "release" });
      },
    },
    gameOf: () => game,
    ctxOf: () => ({
      table: {},
      session: {},
      io: { broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {} },
      send() {},
    }),
    send: (_ws, id, payload) => events.push({ name: "send", value: { id, payload } }),
    leaveHundred() {
      events.push({ name: "hundred" });
    },
    pushPoint() {
      events.push({ name: "point" });
    },
    persist() {
      events.push({ name: "close-persist" });
    },
  };
  return {
    ws,
    table,
    session,
    runtime,
    game,
    context,
    events,
    errors,
    get bound() {
      return bound;
    },
  };
}

test("join and leave waits retain unknown results and an older completion cannot clear a newer task or its shared status", async () => {
  const f = fixture(),
    departure = createRoomDeparture(f.context),
    old = deferred(),
    next = deferred();
  f.session.roomJoinTask = old.promise;
  const waiting = departure.finishPendingJoin(f.session);
  f.session.roomJoinTask = next.promise;
  const value = { original: true };
  old.resolve(value);
  assert.equal(await waiting, value);
  assert.equal(f.session.roomJoinTask, next.promise);
  const following = departure.finishPendingJoin(f.session);
  next.resolve("next");
  assert.equal(await following, "next");
  assert.equal(f.session.roomJoinTask, undefined);
  const failed = deferred(),
    failure = Error("original leave failed");
  f.session.leaveTask = failed.promise;
  const wait = assert.rejects(
      departure.finishPendingLeave(f.session),
      (error) => error === failure,
    ),
    status = departure.leaveTaskStatus.get(failed.promise)!;
  assert.equal(status.settled, false);
  failed.reject(failure);
  await wait;
  assert.equal(status.settled, true);
  assert.equal(f.session.leaveTask, undefined);
  const verify = () => {
    // @ts-expect-error Pending joins retain asynchronous results.
    f.session.roomJoinTask = 42;
    // @ts-expect-error Resident cash-out progress is numeric.
    f.session.roomLeave!.cash = "25";
  };
  void verify;
});

test("real departure replacement joins the old cash-out and retains its exact ledger without repeating credit or detachment", async () => {
  const f = fixture(),
    hot = historyFixture([
      fileURLToPath(new URL("../../game-server/src/session-control.ts", import.meta.url)),
    ]),
    gate = deferred(),
    started = deferred();
  let credits = 0;
  f.runtime.wallet.credit = async (account, amount, meta) => {
    credits++;
    f.events.push({ name: "credit", value: meta.operation });
    started.resolve();
    await gate.promise;
    account.wallet! += amount;
    return { ok: true };
  };
  try {
    hot.write(0);
    const old: typeof import("../../game-server/src/session-control.ts") = await hot.load(0, 0),
      first = old.createRoomDeparture(f.context),
      pending = first.leaveTable(f.ws, f.session, f.table, f.game);
    await started.promise;
    const ledger = f.session.roomLeave!,
      owner = f.runtime.leaveTaskStatus,
      status = owner!.get(f.session.leaveTask!)!;
    assert.equal(ledger.detached, true);
    assert.equal(ledger.credited, false);
    hot.write(1);
    const module: typeof import("../../game-server/src/session-control.ts") = await hot.load(0, 1),
      second = module.createRoomDeparture({
        ...f.context,
        gameOf: () => assert.fail("old cleanup must retain original game"),
      });
    const joined = second.leaveTable(f.ws, f.session, f.table, {
      onLeave: () => assert.fail("new leave replayed"),
    });
    assert.equal(f.session.roomLeave, ledger);
    assert.equal(second.leaveTaskStatus, owner);
    assert.equal(credits, 1);
    gate.resolve();
    await Promise.all([pending, joined]);
    assert.equal(f.session.wallet, 125);
    assert.equal(credits, 1);
    assert.equal(status.settled, true);
    assert.equal(f.session.leaveTask, undefined);
    assert.equal(f.session.roomLeave, undefined);
    assert.equal(f.events.filter((event) => event.name === "leave").length, 1);
    assert.equal(f.events.filter((event) => event.name === "persist").length, 1);
  } finally {
    gate.resolve();
    hot.close();
  }
});

test("explicit retry after persistence failure reuses credited cash-out progress and competition or slots never credit that cash", async () => {
  const f = fixture(),
    failure = Error("persist unavailable");
  let writes = 0;
  f.runtime.wallet.persist = () => {
    if (++writes === 1) throw failure;
  };
  const first = createRoomDeparture(f.context);
  await assert.rejects(
    first.leaveTable(f.ws, f.session, f.table, f.game),
    (error) => error === failure,
  );
  const ledger = f.session.roomLeave!;
  assert.equal(ledger.detached, true);
  assert.equal(ledger.credited, true);
  assert.equal(ledger.persisted, false);
  assert.equal(f.session.wallet, 125);
  assert.equal(f.session.leaveTask, undefined);
  const next = createRoomDeparture(f.context);
  await next.leaveTable(f.ws, f.session, f.table, f.game);
  assert.equal(writes, 2);
  assert.equal(f.session.wallet, 125);
  assert.equal(f.events.filter((event) => event.name === "credit").length, 1);
  assert.equal(f.events.filter((event) => event.name === "leave").length, 1);
  assert.equal(f.session.roomLeave, undefined);
  for (const [kind, roomType] of [
    ["normal", 101],
    ["slots", 61],
  ] as const) {
    const x = fixture(kind, roomType),
      departure = createRoomDeparture(x.context);
    await departure.leaveTable(x.ws, x.session, x.table, x.game);
    assert.equal(x.session.wallet, 100);
    assert.equal(
      x.events.some((event) => event.name === "credit" || event.name === "persist"),
      false,
    );
    assert.ok(x.events.some((event) => event.name === "send"));
  }
});

test("disconnect continues after failed join then drops the original session and releases its lease, while a rejected seated exit leaves state intact", async () => {
  const f = fixture(),
    failure = Error("join failed"),
    gate = deferred();
  f.session.inRoom = false;
  f.session.roomJoinTask = gate.promise;
  const departure = createRoomDeparture(f.context),
    closing = departure.closeSession(f.ws);
  gate.reject(failure);
  await closing;
  assert.equal(f.session.roomJoinTask, undefined);
  assert.equal(f.bound, false);
  assert.deepEqual(f.errors, [["closing after room join failed", "join failed"]]);
  assert.deepEqual(
    f.events.map((event) => event.name),
    ["hundred", "drop", "release"],
  );
  const x = fixture(),
    guard = createRoomDeparture(x.context);
  assert.equal(
    guard.rejectSeatedExit(x.ws, x.session, x.table, { ...x.game, canExitRoom: () => false }),
    true,
  );
  assert.equal(x.session.inRoom, true);
  assert.equal(x.session.roomLeave, undefined);
  assert.equal(x.events.length, 1);
  assert.equal((x.events[0].value as { id: number }).id, 9999);
  assert.equal(guard.rejectSeatedExit(x.ws, x.session, x.table, x.game), false);
});
