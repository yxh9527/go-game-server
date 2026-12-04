import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as lifecycle from "../../../game-server/src/core/room-lifecycle.ts";
import type {
  ExpiryTable,
  ExpirySession,
  RoomExpiryContext,
} from "../../../game-server/src/core/room-expiry-types.ts";
import type { ControlSocket } from "../../../game-server/src/session-control-types.ts";
import { PUSH } from "../../../game-server/src/messages.ts";
import { historyFixture } from "../../fixtures/hot-history.mts";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};
function fixture() {
  const ws: ControlSocket = { readyState: 1 },
    session: ExpirySession = {
      userId: 42,
      agentId: 7,
      roomId: 700000,
      gameId: "holdem",
      inRoom: true,
      wallet: 100,
    };
  const table: ExpiryTable = {
    roomId: 700000,
    roomType: 19,
    gameId: "holdem",
    agentId: 7,
    phase: "idle",
    members: [
      { uid: 42, point: 25 },
      { uid: 900, point: 500, bot: true },
    ],
    observers: [],
    hand: null,
    history: [{}],
    playerPanelHands: new Map([[1, {}]]),
    playerPanelBots: new Map([[1, {}]]),
    fairCodes: new Map([[1, {}]]),
  };
  let registered: unknown = table;
  const events: { name: string; value?: unknown }[] = [],
    faults: unknown[] = [],
    sessions = new Map<ControlSocket, ExpirySession>([[ws, session]]);
  const context: RoomExpiryContext = {
    runtime: {
      registry: {
        sessions,
        getTable: () => registered,
        removeTable() {
          events.push({ name: "remove" });
          registered = null;
        },
      },
      wallet: {
        load(account) {
          events.push({ name: "load" });
          account.wallet = 100;
        },
        credit(account, amount, meta) {
          events.push({ name: "credit", value: meta.operation });
          account.wallet! += amount;
          return { ok: true };
        },
        persist() {
          events.push({ name: "persist" });
        },
      },
    },
    lifecycle,
    features: { recordCarryOut: () => events.push({ name: "record" }) },
    sessions: { updateRoom: () => events.push({ name: "update" }) },
    cashWallet: {
      releaseCarry: () => {
        events.push({ name: "carry" });
        return true;
      },
    },
    hasCarry: () => false,
    PUSH,
    pushPoint: () => events.push({ name: "point" }),
    send: (_socket, id, payload) => events.push({ name: "send", value: { id, payload } }),
    logGameServerFault: (_runtime, error) => faults.push(error),
  };
  return {
    ws,
    session,
    table,
    context,
    events,
    faults,
    sessions,
    replace(row: unknown) {
      registered = row;
    },
    get registered() {
      return registered;
    },
  };
}

test("expiry contracts retain payout progress, scope the original session list and only clear a room after its cash-out is persisted", async () => {
  const f = fixture(),
    other = { ...f.session, agentId: 8 },
    otherSocket = { readyState: 1 };
  f.sessions.set(otherSocket, other);
  f.table.phase = "playing";
  const expire = lifecycle.createRoomExpiry(f.context);
  await expire.expireRoom(f.table, 1000);
  assert.equal(f.table.closure, undefined);
  assert.equal(f.events.length, 0);
  f.table.phase = "idle";
  const hands = f.table.playerPanelHands!;
  await expire.expireRoom(f.table, 1000);
  assert.equal(f.session.wallet, 125);
  assert.equal(f.session.inRoom, false);
  assert.equal(f.session.roomClosing, false);
  assert.equal(other.inRoom, true);
  assert.equal(f.table.closure!.payouts.size, 1);
  const payout = f.table.closure!.payouts.get(42)!;
  assert.equal(payout.session, f.session);
  assert.equal(payout.credited, true);
  assert.equal(payout.persisted, true);
  assert.equal(f.events.find((event) => event.name === "credit")!.value, payout);
  assert.equal(f.registered, null);
  assert.equal(hands.size, 0);
  assert.deepEqual(f.table.members, []);
  assert.ok(
    f.events.findIndex((event) => event.name === "persist") <
      f.events.findIndex((event) => event.name === "send"),
  );
  const verify = () => {
    // @ts-expect-error Stored payout amounts are actual numeric progress.
    payout.amount = "25";
    // @ts-expect-error Room closure work remains a Promise.
    f.table.closureTask = 42;
  };
  void verify;
});

test("real expiry factory replacement returns one original cash-out task and waits before clearing resident data", async () => {
  const f = fixture(),
    gate = deferred(),
    started = deferred(),
    hot = historyFixture([
      fileURLToPath(new URL("../../../game-server/src/core/room-lifecycle.ts", import.meta.url)),
    ]);
  let credits = 0;
  f.context.runtime.wallet.credit = async (account, amount) => {
    credits++;
    started.resolve();
    await gate.promise;
    account.wallet! += amount;
    return { ok: true };
  };
  try {
    hot.write(0);
    const old: typeof lifecycle = await hot.load(0, 0),
      first = old.createRoomExpiry({ ...f.context, lifecycle: old }),
      pending = first.expireRoom(f.table, 1000);
    await started.promise;
    const closure = f.table.closure!,
      members = f.table.members,
      task = f.table.closureTask;
    hot.write(1);
    const module: typeof lifecycle = await hot.load(0, 1),
      next = module.createRoomExpiry({ ...f.context, lifecycle: module });
    assert.equal(next.expireRoom(f.table, 2000), pending);
    assert.equal(f.table.closure, closure);
    assert.equal(f.table.closureTask, task);
    assert.equal(f.table.members, members);
    assert.equal(f.registered, f.table);
    assert.equal(credits, 1);
    gate.resolve();
    await pending;
    await Promise.resolve();
    assert.equal(f.session.wallet, 125);
    assert.equal(credits, 1);
    assert.equal(f.table.closureTask, undefined);
    assert.equal(closure.closedAt, 1000);
    assert.equal(f.registered, null);
    assert.equal(f.faults.length, 0);
  } finally {
    gate.resolve();
    hot.close();
  }
});

test("persistence failure retains credited progress for the next explicit expiry call and old cleanup cannot remove a replacement table", async () => {
  const f = fixture(),
    failure = Error("original persist failure");
  let writes = 0;
  f.context.runtime.wallet.persist = () => {
    if (++writes === 1) throw failure;
  };
  const first = lifecycle.createRoomExpiry(f.context);
  await assert.rejects(first.expireRoom(f.table, 1000), (error) => error === failure);
  await Promise.resolve();
  const closure = f.table.closure!,
    payout = closure.payouts.get(42)!,
    members = f.table.members;
  assert.equal(payout.credited, true);
  assert.equal(payout.persisted, false);
  assert.equal(f.session.wallet, 125);
  assert.equal(f.table.members, members);
  assert.equal(f.table.closureTask, undefined);
  assert.equal(f.session.roomClosing, true);
  assert.equal(f.faults[0], failure);
  const replacement = { roomId: f.table.roomId, original: false };
  f.replace(replacement);
  const next = lifecycle.createRoomExpiry(f.context);
  await next.expireRoom(f.table, 2000);
  assert.equal(f.events.filter((event) => event.name === "credit").length, 1);
  assert.equal(writes, 2);
  assert.equal(f.session.wallet, 125);
  assert.equal(f.table.closure, closure);
  assert.equal(closure.closedAt, 1000);
  assert.equal(f.registered, replacement);
  assert.equal(
    f.events.some((event) => event.name === "remove"),
    false,
  );
});

test("carry release and offline wallet lookup retain their original branches while rejected credit cannot clear the room", async () => {
  const carry = fixture();
  carry.context.hasCarry = () => true;
  await lifecycle.createRoomExpiry(carry.context).expireRoom(carry.table, 1000);
  assert.equal(carry.events.filter((event) => event.name === "carry").length, 1);
  assert.equal(
    carry.events.some((event) => event.name === "credit"),
    false,
  );
  const offline = fixture();
  offline.sessions.clear();
  await lifecycle.createRoomExpiry(offline.context).expireRoom(offline.table, 1000);
  const account = offline.table.closure!.payouts.get(42)!.session!;
  assert.equal(account.userId, 42);
  assert.equal(account.wallet, 125);
  assert.equal(offline.events.filter((event) => event.name === "load").length, 1);
  const rejected = fixture();
  rejected.context.runtime.wallet.credit = () => ({ ok: false });
  await assert.rejects(
    lifecycle.createRoomExpiry(rejected.context).expireRoom(rejected.table, 1000),
    /Room refund rejected/,
  );
  await Promise.resolve();
  const payout = rejected.table.closure!.payouts.get(42)!;
  assert.equal(payout.credited, false);
  assert.equal(payout.persisted, false);
  assert.equal(rejected.table.members.length, 2);
  assert.equal(rejected.registered, rejected.table);
  assert.equal(
    rejected.events.some((event) => event.name === "persist" || event.name === "send"),
    false,
  );
  assert.equal(rejected.faults.length, 1);
});
