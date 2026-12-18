import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoundFinance,
  estimateSeatLiabilityScore,
  scoreToMoney,
} from "../../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes";
import { seatFinanceAuthority } from "../../fixtures/seat-finance-authority";
import { bindSeatFunding } from "../../../game-server/src/core/seat/funding-policy";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { createRegistry } from "../../../game-server/src/registry";
import { loadGames } from "../../../game-server/src/games/catalog";
import { seedRooms } from "../../../cache/rpc/seed";
import * as niuniu from "../../../game-server/src/games/niuniu/engine";
import type { GameRuntime, PlayerSession } from "../../../shared/types";

test("estimateSeatLiabilityScore sums non-bot opening chips only", () => {
  assert.equal(
    estimateSeatLiabilityScore([
      { openingPoint: 10000, bot: false },
      { openingPoint: 8000, bot: true },
      { member: { point: 5000, bot: false } },
    ]),
    15000,
  );
  assert.equal(estimateSeatLiabilityScore([{ openingPoint: 1000, bot: true }]), 0);
});

test("reserveLiabilityCap prePays with LIABILITY_CAP and settleNet forwards reservationId", async () => {
  const authority = seatFinanceAuthority();
  for (const uid of [42, 43]) {
    authority.add(uid);
    authority.account(uid).carry = {
      token: "t-" + uid,
      tableKey: "7:niuniu:1",
      amount: 10000,
      revision: 1,
    };
  }
  const controller = createRoundFinance(authority.common, {
    routes: createGameRouteIndex([
      {
        gameType: 1004,
        roomType: 24,
        number: 92024,
        symbol: "test-niuniu",
        state: 1,
        isFrozen: 0,
      },
    ]),
  });
  const table = {
    agentId: 7,
    roomId: 240001,
    roomType: 24,
    currentInning: 1,
    cfg: { game_type: 1004, room_type: 24, game_number: 92024, finance_level: 1 },
  };
  bindSeatFunding(table, "carry-net");
  const sessions: PlayerSession[] = [
    { userId: 42, agentId: 7, currency: "CNY" },
    { userId: 43, agentId: 7, currency: "CNY" },
  ];
  const round = {};
  for (const session of sessions) {
    await controller.bet(
      table,
      round,
      session,
      [{ areaId: "seat-participant", amount: 0 }],
      {},
      { token: "t-" + session.userId, tableKey: "7:niuniu:1", revision: 1 },
    );
  }
  const reserved = await controller.reserveLiabilityCap(
    table,
    round,
    sessions.map((session) => ({ session, payout: 10000 })),
    { kind: "liability-cap", liability: 20000 },
  );
  assert.ok(reserved.reservationId);
  const prePay = authority.calls.find((c) => c.method === "prePay");
  assert.equal(prePay.request.reservationMode, "LIABILITY_CAP");
  assert.deepEqual(
    prePay.request.items.map((item) => item.payout).sort(),
    [scoreToMoney(10000), scoreToMoney(10000)],
  );
  await controller.settleNet(
    table,
    round,
    [
      {
        session: sessions[0],
        score: 3000,
        carry: { token: "t-42", tableKey: "7:niuniu:1", revision: 1 },
      },
      {
        session: sessions[1],
        score: -3000,
        carry: { token: "t-43", tableKey: "7:niuniu:1", revision: 1 },
      },
    ],
    { roomId: 240001, inning: 1, results: [] },
  );
  const settlement = authority.calls.find((c) => c.method === "settlement");
  assert.equal(settlement.request.mode, "SEAT_NET");
  assert.equal(settlement.request.reservationId, reserved.reservationId);
});

test("beginSeatFinance triggers LIABILITY_CAP after zero-amount seat registration", async () => {
  const games = await loadGames(),
    configs = seedRooms(),
    type = 24,
    game = games.byRoomType.get(type)!,
    row = { ...configs.find((c) => Number(c.room_type) === type), finance_level: 1 };
  const table = game.createTable(Number(row.game_room_config_id) * 10000, type, row);
  table.agentId = 7;
  const authority = seatFinanceAuthority(),
    wallet = createAuthoritativeWallet({ common: authority.common }),
    registry = createRegistry(),
    sessions: PlayerSession[] = [];
  registry.setTable(table.roomId, table, 7, game.id);
  const runtime: GameRuntime = { env: "prod", wallet, registry, log: { error() {} } };
  wallet.configureLottery(
    createRoundFinance(authority.common, {
      routes: createGameRouteIndex([
        {
          gameType: row.game_type,
          roomType: type,
          number: row.game_number,
          symbol: "test-seat-" + type,
          state: 1,
          isFrozen: 0,
        },
      ]),
    }),
    [type],
  );
  for (let i = 0; i < 2; i++) {
    const uid = 42 + i;
    authority.add(uid);
    const session: PlayerSession = {
      userId: uid,
      agentId: 7,
      currency: "CNY",
      authenticated: true,
      roomId: table.roomId,
      gameId: game.id,
    };
    registry.bind({}, session);
    sessions.push(session);
    await wallet.load(session);
    const member = { uid, pos: i, point: 0, name: "test-" + uid, state: 2, bot: false };
    table.members.push(member);
    await wallet.run(() => wallet.reserveCarry(session, member, table, 10000), runtime);
  }
  const messages: unknown[] = [],
    send = (id: number, data: unknown) =>
      wallet.deliver(() => messages.push({ id, data: structuredClone(data) }));
  const io = {
    env: "prod",
    wallet,
    broadcast: send,
    send: (_ws: unknown, id: number, data: unknown) => send(id, data),
    sendUser: (_uid: number, id: number, data: unknown) => send(id, data),
    forEachPlayer: (fn: (s: PlayerSession) => void) => sessions.forEach(fn),
    sessionFor: (uid: number) => sessions.find((s) => s.userId === uid),
  };
  await wallet.run(() => niuniu.begin(io, table, 1000), runtime);
  const methods = authority.calls.map((c) => c.method);
  assert.ok(methods.filter((m) => m === "bet").length >= 2);
  assert.ok(methods.includes("prePay"));
  const betIndex = methods.lastIndexOf("bet");
  const prePayIndex = methods.indexOf("prePay");
  assert.ok(prePayIndex > betIndex, "liability reserve must follow zero-amount bets");
  const prePay = authority.calls.find((c) => c.method === "prePay");
  assert.equal(prePay.request.reservationMode, "LIABILITY_CAP");
  assert.equal(
    prePay.request.items.reduce((sum: number, item: { payout: string }) => sum + Number(item.payout), 0),
    200,
  );
  assert.equal(table.hand?.seatLiabilityReservationId, "reservation-" + prePay.request.roundId);
});
