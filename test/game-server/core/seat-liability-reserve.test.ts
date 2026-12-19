import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoundFinance,
  estimateSeatLiabilityScore,
  scoreToMoney,
  SEAT_LIABILITY_CAP_ROOM_TYPES,
} from "../../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes";
import { seatFinanceAuthority } from "../../fixtures/seat-finance-authority";
import { bindSeatFunding } from "../../../game-server/src/core/seat/funding-policy";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { createRegistry } from "../../../game-server/src/registry";
import { loadGames } from "../../../game-server/src/games/catalog";
import { seedRooms } from "../../../cache/rpc/seed";
import * as sss from "../../../game-server/src/games/sss/engine";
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

test("SEAT_LIABILITY_CAP_ROOM_TYPES is empty (no opening CAP games)", () => {
  assert.equal(SEAT_LIABILITY_CAP_ROOM_TYPES.size, 0);
  assert.equal(SEAT_LIABILITY_CAP_ROOM_TYPES.has(27), false);
  assert.equal(SEAT_LIABILITY_CAP_ROOM_TYPES.has(24), false);
});

test("reserveLiabilityCap prePays with LIABILITY_CAP and settleNet forwards reservationId", async () => {
  // API retained; temporarily enable room 27 for protocol coverage.
  SEAT_LIABILITY_CAP_ROOM_TYPES.add(27);
  try {
    const authority = seatFinanceAuthority();
    for (const uid of [42, 43]) {
      authority.add(uid);
      authority.account(uid).carry = {
        token: "t-" + uid,
        tableKey: "7:sss:1",
        amount: 10000,
        revision: 1,
      };
    }
    const controller = createRoundFinance(authority.common, {
      routes: createGameRouteIndex([
        {
          gameType: 1007,
          roomType: 27,
          number: 92027,
          symbol: "test-sss",
          state: 1,
          isFrozen: 0,
        },
      ]),
    });
    const table = {
      agentId: 7,
      roomId: 270001,
      roomType: 27,
      currentInning: 1,
      cfg: { game_type: 1007, room_type: 27, game_number: 92027, finance_level: 1 },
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
        { token: "t-" + session.userId, tableKey: "7:sss:1", revision: 1 },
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
    const settleOutcome = { roomId: 270001, inning: 1, results: [{ uid: 42, score: 3000 }] };
    await controller.settleNet(
      table,
      round,
      [
        {
          session: sessions[0],
          score: 3000,
          carry: { token: "t-42", tableKey: "7:sss:1", revision: 1 },
        },
        {
          session: sessions[1],
          score: -3000,
          carry: { token: "t-43", tableKey: "7:sss:1", revision: 1 },
        },
      ],
      settleOutcome,
    );
    const settlement = authority.calls.find((c) => c.method === "settlement");
    assert.equal(settlement.request.mode, "SEAT_NET");
    assert.equal(settlement.request.reservationId, reserved.reservationId);
    assert.notEqual(
      settlement.request.outcomeHash,
      prePay.request.outcomeHash,
      "CAP settle may use a different outcomeHash than the opening cap reserve",
    );
    assert.equal(
      authority.calls.filter((c) => c.method === "prePay").length,
      1,
      "CAP settle must not REPLACE just because settle hash differs",
    );
  } finally {
    SEAT_LIABILITY_CAP_ROOM_TYPES.delete(27);
  }
});

test("settleNet forwards reservationId for exact (non-CAP) PrePay", async () => {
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
  await controller.reserve(
    table,
    round,
    sessions.map((session) => ({ session, payout: 5000 })),
    {
      kind: "seat-prepay",
      roomId: 240001,
      inning: 1,
      payouts: [
        { uid: 42, payout: 5000 },
        { uid: 43, payout: 5000 },
      ],
    },
  );
  const prePay = authority.calls.find((c) => c.method === "prePay");
  assert.ok(prePay);
  assert.equal(prePay.request.reservationMode || "", "");
  const seatOutcome = {
    kind: "seat-prepay",
    roomId: 240001,
    inning: 1,
    payouts: [
      { uid: 42, payout: 5000 },
      { uid: 43, payout: 5000 },
    ],
  };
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
    seatOutcome,
  );
  const settlement = authority.calls.find((c) => c.method === "settlement");
  assert.equal(settlement.request.mode, "SEAT_NET");
  assert.equal(settlement.request.reservationId, "reservation-" + prePay.request.roundId);
  assert.equal(settlement.request.outcomeHash, prePay.request.outcomeHash);
});

test("settleNet totalNet≤0 after lost PrePay receipt settles without REPLACE", async () => {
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
    roomId: 240002,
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
  const bet = authority.calls.find((c) => c.method === "bet");
  assert.ok(bet?.request.roundId);
  // Plant RESERVED on B only — A never adopted (lost PrePay ack).
  await authority.common.finance("prePay", {
    roundId: bet.request.roundId,
    requestId: "plant-stale",
    betDigest: "digest-2",
    outcomeHash: "stale-remote-win",
    items: [
      { userId: 42, currencyType: "CNY", payout: "50.00" },
      { userId: 43, currencyType: "CNY", payout: "0.00" },
    ],
  });
  const planted = authority.calls.filter((c) => c.method === "prePay").at(-1);
  assert.ok(planted);
  await controller.settleNet(
    table,
    round,
    [
      {
        session: sessions[0],
        score: -2000,
        carry: { token: "t-42", tableKey: "7:niuniu:1", revision: 1 },
      },
      {
        session: sessions[1],
        score: 2000,
        carry: { token: "t-43", tableKey: "7:niuniu:1", revision: 1 },
      },
    ],
    {
      kind: "seat-final",
      roomId: 240002,
      inning: 1,
      results: [
        { uid: 42, score: -2000 },
        { uid: 43, score: 2000 },
      ],
    },
  );
  assert.ok(authority.calls.some((c) => c.method === "getRoundFinanceState"));
  const settlement = authority.calls.find((c) => c.method === "settlement");
  assert.equal(settlement.request.mode, "SEAT_NET");
  assert.ok(settlement.request.reservationId, "may forward recovered reservationId");
  const replacePay = authority.calls.find(
    (c) => c.method === "prePay" && c.request.replaceReservationId,
  );
  assert.equal(
    replacePay,
    undefined,
    "totalNet≤0 must not REPLACE stale remote outcomeHash",
  );
  assert.equal(
    authority.calls.filter((c) => c.method === "prePay").length,
    1,
    "only the planted stale PrePay; settle must not issue a second PrePay",
  );
});

test("settleNet positive totalNet with stale remote hash fails without REPLACE", async () => {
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
    roomId: 240003,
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
  const bet = authority.calls.find((c) => c.method === "bet");
  assert.ok(bet?.request.roundId);
  await authority.common.finance("prePay", {
    roundId: bet.request.roundId,
    requestId: "plant-stale-positive",
    betDigest: "digest-2",
    outcomeHash: "stale-remote-win",
    items: [
      { userId: 42, currencyType: "CNY", payout: "50.00" },
      { userId: 43, currencyType: "CNY", payout: "0.00" },
    ],
  });
  // Asymmetric nets → totalNet>0 → needs pool; stale hash must not REPLACE.
  await assert.rejects(
    () =>
      controller.settleNet(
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
            score: -1000,
            carry: { token: "t-43", tableKey: "7:niuniu:1", revision: 1 },
          },
        ],
        {
          kind: "seat-final",
          roomId: 240003,
          inning: 1,
          results: [
            { uid: 42, score: 3000 },
            { uid: 43, score: -1000 },
          ],
        },
      ),
    /ROUND_CONFLICT|Financial business request rejected/,
  );
  assert.equal(
    authority.calls.find((c) => c.method === "prePay" && c.request.replaceReservationId),
    undefined,
    "positive totalNet must not send replaceReservationId",
  );
  assert.equal(authority.calls.filter((c) => c.method === "settlement").length, 0);
});

test("settleNet negative totalNet does not REPLACE stale remote hash", async () => {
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
    roomId: 240004,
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
  const bet = authority.calls.find((c) => c.method === "bet");
  assert.ok(bet?.request.roundId);
  await authority.common.finance("prePay", {
    roundId: bet.request.roundId,
    requestId: "plant-stale-neg",
    betDigest: "digest-2",
    outcomeHash: "stale-remote-win",
    items: [
      { userId: 42, currencyType: "CNY", payout: "50.00" },
      { userId: 43, currencyType: "CNY", payout: "0.00" },
    ],
  });
  await controller.settleNet(
    table,
    round,
    [
      {
        session: sessions[0],
        score: -3000,
        carry: { token: "t-42", tableKey: "7:niuniu:1", revision: 1 },
      },
      {
        session: sessions[1],
        score: 1000,
        carry: { token: "t-43", tableKey: "7:niuniu:1", revision: 1 },
      },
    ],
    {
      kind: "seat-final",
      roomId: 240004,
      inning: 1,
      results: [
        { uid: 42, score: -3000 },
        { uid: 43, score: 1000 },
      ],
    },
  );
  assert.equal(
    authority.calls.find((c) => c.method === "prePay" && c.request.replaceReservationId),
    undefined,
    "negative totalNet must not REPLACE",
  );
  assert.equal(authority.calls.filter((c) => c.method === "settlement").length, 1);
});

test("sss beginSeatFinance does not reserve LIABILITY_CAP", async () => {
  const games = await loadGames(),
    configs = seedRooms(),
    type = 27,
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
  await wallet.run(() => sss.begin(io, table as never, 1000), runtime);
  const methods = authority.calls.map((c) => c.method);
  assert.ok(methods.filter((m) => m === "bet").length >= 2);
  assert.equal(methods.includes("prePay"), false);
  assert.equal(table.hand?.seatLiabilityReservationId, undefined);
});

test("niuniu beginSeatFinance does not reserve LIABILITY_CAP", async () => {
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
  await wallet.run(() => niuniu.begin(io, table as never, 1000), runtime);
  const methods = authority.calls.map((c) => c.method);
  assert.ok(methods.filter((m) => m === "bet").length >= 2);
  assert.equal(methods.includes("prePay"), false);
  assert.equal(table.hand?.seatLiabilityReservationId, undefined);
});
