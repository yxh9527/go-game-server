import test from "node:test";
import assert from "node:assert/strict";
import type { RoomState, GameRuntime } from "../../shared/types.ts";
import { prepareClosure } from "../../game-server/src/core/room-lifecycle.ts";
import { initializeRoomStats, syncMembers } from "../../game-server/src/core/room-features.ts";
import { createRegistry } from "../../game-server/src/registry.ts";
import { createHandler } from "../../game-server/src/create-handler.ts";

function room() {
  const session = { userId: 42, agentId: 7, wallet: 1000 },
    member = { uid: 42, pos: 0, point: 100, bot: false };
  const table: RoomState = {
    roomId: 700000,
    roomType: 19,
    agentId: 7,
    gameId: "holdem",
    kind: "normal",
    cfg: { game_room_config_id: 70, play_mode: 0 },
    phase: "idle",
    members: [member],
    observers: [],
    currentInning: 1,
  };
  return { table, session, member };
}

test("compatibility rooms constrain declared payout, statistics and ownership fields even while game-specific extensions remain", () => {
  const f = room();
  f.table.partialCarryOut = {
    member: f.member,
    session: f.session,
    amount: 25,
    reserved: false,
    credited: true,
    persisted: false,
  };
  f.table.roundAdmission = {
    inning: 1,
    payouts: [
      {
        member: f.member,
        session: f.session,
        amount: 100,
        credited: false,
        persisted: false,
        removed: false,
      },
    ],
  };
  initializeRoomStats(f.table);
  syncMembers(f.table);
  assert.equal(f.table.partialCarryOut.session, f.session);
  assert.equal(f.table.roomFeatures!.players.get(42)!.totalPoint, 100);
  const verify = () => {
    // @ts-expect-error Cash progress carries numeric amounts.
    f.table.partialCarryOut!.amount = "25";
    // @ts-expect-error Ledger progress is an explicit boolean.
    f.table.partialCarryOut!.credited = "confirmed";
    // @ts-expect-error Admission checkpoints retain numeric innings.
    f.table.roundAdmission!.inning = "1";
    // @ts-expect-error Recorded statistics cannot be replaced with an unstructured object.
    f.table.roomFeatures = { totalHands: 1 };
    // @ts-expect-error Player statistics retain numeric keys and the actual totals contract.
    f.table.roomFeatures!.players.set("42", {});
    // @ts-expect-error Published room owner identifiers remain strings.
    f.table.gameServerId = 42;
    // @ts-expect-error Closing payouts retain numeric player IDs.
    f.table.closure!.payouts.set("42", { amount: 100 });
  };
  void verify;
});

test("real closure and statistics helpers keep original progress objects without paying or replacing members", () => {
  const f = room(),
    members = f.table.members,
    stats = initializeRoomStats(f.table),
    players = stats.players;
  syncMembers(f.table);
  const player = players.get(42)!,
    closure = prepareClosure(f.table, 1000);
  assert.equal(f.table.closure, closure);
  assert.equal(closure.payouts.get(42)!.amount, 100);
  assert.equal(f.table.closing, true);
  assert.equal(f.table.phase, "closed");
  const payout = closure.payouts.get(42)!;
  payout.credited = true;
  assert.equal(prepareClosure(f.table, 2000), closure);
  assert.equal(closure.payouts.get(42), payout);
  assert.equal(payout.credited, true);
  assert.equal(payout.persisted, false);
  assert.equal(closure.closedAt, 1000);
  assert.equal(initializeRoomStats(f.table), stats);
  assert.equal(f.table.roomFeatures!.players, players);
  assert.equal(players.get(42), player);
  assert.equal(f.table.members, members);
  assert.equal(f.member.point, 100);
  assert.equal(f.session.wallet, 1000);
  const invalid = room();
  invalid.member.point = -1;
  assert.throws(() => prepareClosure(invalid.table, 1000), /Invalid room closure balance/);
  assert.equal(invalid.table.closure, undefined);
  assert.equal(invalid.table.closing, undefined);
  assert.equal(invalid.table.phase, "idle");
});

test("handler replacement preserves partial carry-out, round admission and closure progress on the same room", async () => {
  const f = room(),
    registry = createRegistry(),
    stats = initializeRoomStats(f.table);
  syncMembers(f.table);
  const closure = prepareClosure(f.table, Date.now()),
    payout = closure.payouts.get(42)!;
  payout.session = f.session;
  payout.credited = true;
  f.table.partialCarryOut = {
    member: f.member,
    session: f.session,
    amount: 25,
    reserved: false,
    credited: true,
    persisted: false,
  };
  f.table.roundAdmission = {
    inning: 1,
    payouts: [
      {
        member: f.member,
        session: f.session,
        amount: 100,
        credited: true,
        persisted: false,
        removed: false,
      },
    ],
  };
  const partial = f.table.partialCarryOut,
    admission = f.table.roundAdmission,
    player = stats.players.get(42);
  registry.setTable(700000, f.table, 7, "holdem");
  let writes = 0;
  const runtime: GameRuntime = {
    env: "dev",
    hotVersion: "room-state-before",
    registry,
    configs: [],
    findConfig: () => null,
    wallet: {
      async persist() {
        writes++;
      },
    },
    log: {
      info() {},
      warn() {},
      error(...values: unknown[]) {
        assert.fail(values.map(String).join(" "));
      },
    },
  };
  await createHandler(runtime);
  runtime.hotVersion = "room-state-after";
  await createHandler(runtime);
  assert.equal(registry.getTable(700000, 7, "holdem"), f.table);
  assert.equal(f.table.closure, closure);
  assert.equal(closure.payouts.get(42), payout);
  assert.equal(payout.credited, true);
  assert.equal(payout.persisted, false);
  assert.equal(f.table.partialCarryOut, partial);
  assert.equal(f.table.roundAdmission, admission);
  assert.equal(admission.payouts[0].member, f.member);
  assert.equal(partial.session, f.session);
  assert.equal(f.table.roomFeatures, stats);
  assert.equal(stats.players.get(42), player);
  assert.equal(writes, 0);
  assert.equal(f.member.point, 100);
  assert.equal(f.session.wallet, 1000);
});
