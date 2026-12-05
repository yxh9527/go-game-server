import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import * as lifecycle from "../../../game-server/src/core/room/lifecycle";
import type {
  RoomTickContext,
  TickRuntime,
  TickTable,
  TickGame,
  TickSession,
} from "../../../game-server/src/core/room/types";
import type { GameRuntime } from "../../../shared/types";
import type { ControlSocket } from "../../../game-server/src/types";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
function fixture() {
  const table: TickTable = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind: "normal",
    phase: "playing",
    members: [],
    observers: [],
  };
  const events: { name: string; value?: unknown }[] = [],
    errors: unknown[][] = [],
    faults: { event: string; error: unknown; table?: unknown }[] = [];
  const tables = new Map<string, TickTable>([["room", table]]),
    sessions = new Map<ControlSocket, TickSession>(),
    transactions = new AsyncLocalStorage<boolean>();
  const runtime: TickRuntime = {
    env: "dev",
    registry: {
      tables,
      sessions,
      getTable: (id) => [...tables.values()].find((row) => row.roomId === id) || null,
      removeTable(id) {
        events.push({ name: "remove", value: id });
        for (const [key, row] of tables) if (row.roomId === id) tables.delete(key);
      },
      drop(ws) {
        events.push({ name: "drop", value: ws });
        sessions.delete(ws);
      },
    },
    wallet: {
      authoritative: false,
      managed: () => transactions.getStore() === true,
      async run<T>(work: () => T): Promise<Awaited<T>> {
        events.push({ name: "run" });
        return await transactions.run(true, work);
      },
    },
    log: { error: (...values) => errors.push(values) },
  };
  const game: TickGame = {
    tick() {
      events.push({ name: "engine" });
    },
    onLeave: () => 0,
    afterRound() {
      events.push({ name: "round" });
    },
  };
  const context: RoomTickContext = {
    runtime: runtime as unknown as GameRuntime,
    tournament: {
      tick() {
        events.push({ name: "tournament" });
      },
    },
    userCenter: {
      async flush() {
        events.push({ name: "report" });
      },
    },
    smartBet: {
      async flush() {
        events.push({ name: "smart-flush" });
      },
      async tick() {
        events.push({ name: "smart-tick" });
      },
    },
    sessions: {
      async renewAll() {
        events.push({ name: "renew" });
      },
    },
    leaveTaskStatus: new WeakMap(),
    async finishPendingLeave() {
      events.push({ name: "finish-leave" });
    },
    async leaveTable() {
      events.push({ name: "leave" });
    },
    gameOf: () => game,
    tableIo: () => ({ broadcast() {}, sendUser() {}, send() {}, forEachPlayer() {} }),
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
      syncRoomBots() {
        events.push({ name: "bots" });
      },
    },
    async expireRoom() {
      events.push({ name: "expire" });
    },
    pool: {
      expand() {
        events.push({ name: "expand" });
        return [];
      },
    },
    logGameServerFault: (_runtime, error, options) => {
      faults.push({ event: options?.event || "", error, table: options?.table });
    },
  };
  return {
    table,
    tables,
    sessions,
    runtime,
    context,
    game,
    events,
    errors,
    faults,
    ticker: lifecycle.createRoomTick(context),
  };
}

test("an authoritative tick staging smart bets commits them before advancing the game clock", async () => {
  const f = fixture();
  f.runtime.wallet.authoritative = true;
  f.table.smartTasks = new Map([[1, {}]]);
  let placed = true;
  f.context.smartBet.tick = async () => {
    if (!placed) return;
    placed = false;
    return true;
  };
  await f.ticker.tick();
  assert.equal(f.events.filter((e) => e.name === "engine").length, 0);
  await f.ticker.tick();
  assert.equal(f.events.filter((e) => e.name === "engine").length, 1);
});

test("actual tick replacement shares one authoritative cash batch and renewal while older completions preserve newer task references", async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred(),
    lease = deferred();
  f.runtime.wallet.authoritative = true;
  f.runtime.bus = { gameSessions: {} };
  let engines = 0,
    renewals = 0;
  f.game.tick = async () => {
    engines++;
    entered.resolve();
    await gate.promise;
  };
  f.context.sessions.renewAll = async () => {
    renewals++;
    await lease.promise;
  };
  try {
    const old = lifecycle,
      first = old.createRoomTick(f.context),
      pending = first.tick();
    await entered.promise;
    const renewal = f.runtime.sessionRenewTask;
    assert.ok(renewal);
    assert.equal(f.runtime.cashTickTask, pending);
    const next = lifecycle,
      second = next.createRoomTick(f.context);
    assert.equal(second.tick(), pending);
    assert.equal(engines, 1);
    assert.equal(renewals, 1);
    assert.equal(f.events.filter((event) => event.name === "run").length, 1);
    const newerCash = Promise.resolve([]),
      newerLease = Promise.resolve();
    f.runtime.cashTickTask = newerCash;
    f.runtime.sessionRenewTask = newerLease;
    gate.resolve();
    lease.resolve();
    const results = await pending;
    await renewal;
    await Promise.resolve();
    assert.equal(results[0].status, "fulfilled");
    assert.equal(f.runtime.cashTickTask, newerCash);
    assert.equal(f.runtime.sessionRenewTask, newerLease);
    assert.equal(f.tables.get("room"), f.table);
    assert.equal(f.faults.length, 0);
    const verify = () => {
      // @ts-expect-error A cash tick batch remains an observable Promise.
      f.runtime.cashTickTask = 42;
      // @ts-expect-error Per-room ticks require concrete room identities.
      second.tick({ roomId: "700000" });
    };
    void verify;
  } finally {
    gate.resolve();
    lease.resolve();
  }
});

test("restored departure tails are observed once without stalling tick and only selected-room settled departures continue", async () => {
  const f = fixture(),
    gate = deferred(),
    socket: ControlSocket = { readyState: 3 };
  const session: TickSession = {
    userId: 42,
    agentId: 7,
    roomId: 700000,
    gameId: "holdem",
    leaveTask: gate.promise,
    roomLeave: { table: f.table, detached: false, credited: false, persisted: false, cash: 0 },
  };
  f.sessions.set(socket, session);
  const status = { settled: false };
  let observed = 0;
  f.context.finishPendingLeave = async (account) => {
    observed++;
    f.context.leaveTaskStatus.set(account.leaveTask!, status);
    await account.leaveTask;
    status.settled = true;
  };
  const ticker = lifecycle.createRoomTick(f.context);
  const otherTable = { ...f.table, roomId: 710000 },
    otherSocket = { readyState: 3 },
    other = { ...session, roomLeave: { ...session.roomLeave!, table: otherTable } };
  f.sessions.set(otherSocket, other);
  await ticker.tick(f.table);
  await ticker.tick(f.table);
  assert.equal(observed, 1);
  assert.equal(
    f.events.some((event) => event.name === "leave"),
    false,
  );
  assert.equal(
    f.events.some((event) => event.name === "tournament"),
    false,
  );
  assert.equal(f.sessions.get(socket), session);
  gate.resolve();
  await gate.promise;
  await Promise.resolve();
  assert.equal(status.settled, true);
  await ticker.tick(f.table);
  assert.equal(session.leaveTask, undefined);
  assert.equal(other.leaveTask, gate.promise);
  assert.equal(f.events.filter((event) => event.name === "leave").length, 1);
  assert.equal(f.sessions.has(socket), false);
  assert.equal(f.sessions.get(otherSocket), other);
});

test("smart-task and engine continuations cannot touch a replacement room after their original asynchronous work completes", async () => {
  for (const stage of ["smart", "engine"] as const) {
    const f = fixture(),
      gate = deferred(),
      entered = deferred();
    f.table.smartTasks = new Map([[1, {}]]);
    if (stage === "smart")
      f.context.smartBet.tick = async () => {
        entered.resolve();
        await gate.promise;
      };
    else
      f.game.tick = async () => {
        f.events.push({ name: "engine" });
        entered.resolve();
        await gate.promise;
      };
    const pending = f.ticker.tick();
    await entered.promise;
    const replacement = { ...f.table };
    f.tables.set("room", replacement);
    gate.resolve();
    await pending;
    assert.equal(f.tables.get("room"), replacement);
    assert.equal(
      f.events.some((event) => event.name === "bots"),
      false,
    );
    assert.equal(f.events.filter((event) => event.name === "round").length, 1);
    assert.equal(
      f.events.filter((event) => event.name === "engine").length,
      stage === "smart" ? 0 : 1,
    );
  }
});

test("production proof backlog, admission, cash guards and draining retain their original pause and expiry order", async () => {
  const f = fixture();
  f.runtime.env = "prod";
  f.table.fairPersistence = { pending: new Map([[1, {}]]) };
  await f.ticker.tick();
  assert.equal(
    f.events.some((event) => event.name === "proof"),
    true,
  );
  assert.equal(
    f.events.some((event) => event.name === "guard"),
    false,
  );
  delete f.table.fairPersistence;
  const pause = Error("cash confirmation pending");
  f.context.cashWallet.guardCashTable = () => {
    throw pause;
  };
  await f.ticker.tick();
  assert.equal(f.faults.at(-1)!.error, pause);
  assert.equal(f.faults.at(-1)!.event, "cash-table-paused");
  f.context.cashWallet.guardCashTable = () => {};
  f.runtime.userCenterState = { outgoing: { size: 50000 } };
  f.table.hand = null;
  await f.ticker.tick();
  assert.equal(
    f.events.some((event) => event.name === "engine"),
    false,
  );
  f.table.hand = {};
  await f.ticker.tick();
  assert.equal(f.events.filter((event) => event.name === "engine").length, 1);
  const gate = deferred();
  f.game.afterRound = () => gate.promise;
  const pending = f.ticker.tick();
  await Promise.resolve();
  assert.equal(f.events.filter((event) => event.name === "engine").length, 1);
  gate.resolve();
  await pending;
  f.game.afterRound = () => {};
  f.runtime.gameServerDraining = true;
  f.table.phase = "idle";
  f.context.lifecycle.isExpired = () => true;
  await f.ticker.tick();
  assert.equal(typeof f.table.expiresAt, "number");
  assert.equal(f.events.at(-2)!.name, "expire");
  const expiresAt = f.table.expiresAt;
  f.table.mtt = { fault: { message: "voided" } };
  await f.ticker.tick();
  assert.equal(f.table.expiresAt, expiresAt);
});

test("a settling desk does not start another old round inside the engine tick", async () => {
  const f = fixture();
  const started: string[] = [];
  let settled = false;
  const next = { ...f.game, tick() { started.push("new hand"); } };
  f.game.tick = async (ctx) => {
    await Promise.resolve();
    settled = true;
    f.table.phase = "starting";
    if (!ctx.deferReleaseStart) started.push("old hand");
  };
  f.context.gameReleases = {
    atBoundary: () => (settled ? next : f.game) as unknown as import("../../../game-server/src/games/catalog-types").CatalogEntry,
    pending: () => true,
  };
  const { tick } = lifecycle.createRoomTick(f.context);
  await tick(f.table);
  assert.deepEqual(started, []);
  await tick(f.table);
  assert.deepEqual(started, ["new hand"]);
});

test("tick failures keep original fault association and authoritative rejection without replaying engine work", async () => {
  for (const authoritative of [false, true]) {
    const f = fixture(),
      failure = Error("engine failed");
    f.runtime.wallet.authoritative = authoritative;
    f.runtime.wallet.managed = () => true;
    let calls = 0;
    f.game.tick = async () => {
      calls++;
      throw failure;
    };
    if (authoritative) await assert.rejects(f.ticker.tick(f.table), (error) => error === failure);
    else await f.ticker.tick(f.table);
    assert.equal(calls, 1);
    assert.equal(f.faults[0].event, "game-tick-failed");
    assert.equal(f.faults[0].error, failure);
    assert.equal(f.faults[0].table, f.table);
    assert.equal(
      f.events.some((event) => event.name === "bots"),
      false,
    );
  }
  const f = fixture();
  f.game.tick = () => {
    throw "bad provider";
  };
  assert.throws(
    () => f.ticker.tick(),
    (error) =>
      error instanceof Error &&
      error.message === "bad provider" &&
      (error as Error & { gameTable: unknown }).gameTable === f.table,
  );
});
