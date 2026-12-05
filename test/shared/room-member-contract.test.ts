import test from "node:test";
import assert from "node:assert/strict";
import type { RoomMember, GameRuntime } from "../../shared/types";
import { publicSeat, publicObserver } from "../../game-server/src/core/room/member";
import { createRegistry, findConfig } from "../../game-server/src/registry";
import { createWallet, walletOf } from "../../game-server/src/wallet/index";
import { createHandler } from "../../game-server/src/create-handler";
import { encodeFrame } from "../../game-server/src/codec";
import { SEND } from "../../game-server/src/messages";
import { seedRooms } from "../../cache/rpc/seed";

test("shared members constrain seat, money and departure fields without permitting arbitrary extensions", () => {
  const cards: readonly number[] = [1, 2],
    session = { userId: 42, wallet: 1000 },
    member: RoomMember = {
      uid: 42,
      pos: 0,
      point: 500,
      state: 2,
      totalBet: 100,
      streetBet: 100,
      openingPoint: 600,
      pendingDeparture: true,
      standAfterRound: true,
      departureSession: session,
      hole: cards,
      carryMode: "reservation",
    };
  assert.equal(member.departureSession, session);
  assert.equal(member.hole, cards);
  const verify = () => {
    // @ts-expect-error New member ownership fields need a declared capability.
    member.unreviewedBalance = {};
    // @ts-expect-error Accepted player IDs remain numeric.
    member.uid = "42";
    // @ts-expect-error Chips remain numeric protocol score units.
    member.point = "500";
    // @ts-expect-error Departure intent is an explicit boolean.
    member.pendingDeparture = "yes";
    // @ts-expect-error Generic member consumers cannot mutate the game's private cards.
    member.hole!.push(3);
    // @ts-expect-error Private card IDs retain numeric values.
    member.hole = ["1"];
  };
  void verify;
});

test("real member projections preserve their original public fields while hiding cards and departure account ownership", () => {
  const name = { legacy: true },
    cards = [1, 2],
    session = { userId: 42, wallet: 1000 },
    member: RoomMember = {
      uid: 42,
      pos: 2,
      point: 500,
      state: 2,
      name,
      icon: "90024",
      hole: cards,
      pendingDeparture: true,
      standAfterRound: true,
      departureSession: session,
      carryDeadline: 2000,
      folded: true,
      totalBet: 100,
    };
  const original = structuredClone(member),
    seat = publicSeat(member),
    observer = publicObserver(member);
  assert.equal(seat.uid, 42);
  assert.equal(seat.pos, 2);
  assert.equal(seat.point, 500);
  assert.equal(seat.state, 3);
  assert.equal(seat.name, String(name));
  assert.equal(seat.xiaZhuData, 100);
  for (const row of [seat, observer])
    for (const field of ["hole", "departureSession", "pendingDeparture", "standAfterRound"])
      assert.equal(Object.hasOwn(row, field), false);
  assert.deepEqual(member, original);
  assert.equal(member.hole, cards);
  assert.equal(member.departureSession, session);
  assert.equal(member.name, name);
});

test("repeated stand releases a funded member's carry only once", async () => {
  const registry = createRegistry(),
    wallet = createWallet({ mode: "local", local_balance: 10000 }),
    configs = seedRooms(),
    runtime: GameRuntime = {
      env: "dev",
      registry,
      wallet,
      configs,
      findConfig,
      log: {
        info() {},
        warn() {},
        error(...values: unknown[]) {
          assert.fail(values.map(String).join(" "));
        },
      },
    };
  const socket = {
      readyState: 1,
      send() {},
      close() {
        this.readyState = 3;
      },
    },
    row = configs.find((config) => config.game_room_config_id === 70)!;
  assert.ok(row);
  const roomId = Number(row.game_room_config_id) * 10000 + Number(row.room_index || 0),
    handler = await createHandler(runtime);
  await handler.onMessage(
    socket,
    encodeFrame(SEND.ROOM_LOGIN, { userId: 9910042, userToken: "local-only", roomId }),
  );
  await handler.onMessage(socket, encodeFrame(SEND.SEND_JOIN_ROOM, { roomId, roomType: 19 }));
  await handler.onMessage(socket, encodeFrame(SEND.SEND_SITDOWN, { position: 0 }));
  await handler.onMessage(socket, encodeFrame(SEND.SEND_CARRY_SCORE, { carryIn: 5 }));
  const session = registry.session(socket)!,
    table = registry.getTable(roomId, session.agentId, session.gameId)!,
    members = table.members!,
    member = members.find((row) => row.uid === session.userId)!;
  assert.ok(member);
  assert.equal(member.point, 500);
  const cash = walletOf({ wallet });
  assert.equal(cash.available(session) + member.point!, 10000);
  assert.equal(cash.carryRecord(session)?.amount, 500);
  await handler.onMessage(socket, encodeFrame(SEND.SEND_STANDUP));
  assert.equal(
    table.members!.some((row) => row.uid === session.userId),
    false,
  );
  assert.equal(cash.carryRecord(session), null);
  assert.equal(cash.available(session), 10000);
  const balance = session.wallet;
  await handler.onMessage(socket, encodeFrame(SEND.SEND_STANDUP));
  assert.equal(session.wallet, balance);
  assert.equal(cash.carryRecord(session), null);
});
