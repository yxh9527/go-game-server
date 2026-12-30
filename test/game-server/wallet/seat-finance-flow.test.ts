import { resumeSeat, retainDisconnectedSeat } from "../../../game-server/src/core/seat/reconnect";
import type { SeatDepartureTable } from "../../../game-server/src/core/seat/types";
import type { GameRuntime, PlayerSession } from "../../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { seatFinanceAuthority, signedFinanceScore } from "../../fixtures/seat-finance-authority";
import { moneyToScore } from "../../../game-server/src/wallet/round-finance";
import { loadGames } from "../../../game-server/src/games/catalog";
import { seedRooms } from "../../../cache/rpc/seed";
import { createRegistry } from "../../../game-server/src/registry";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { createRoundFinance } from "../../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes";
import * as holdem from "../../../game-server/src/games/holdem/engine";
import * as zjh from "../../../game-server/src/games/zjh/engine";
import * as sgay from "../../../game-server/src/games/sgay/engine";
import * as blackjack from "../../../game-server/src/games/blackjack/engine";
import * as niuniu from "../../../game-server/src/games/niuniu/engine";
import * as sss from "../../../game-server/src/games/sss/engine";
import * as mahjong from "../../../game-server/src/games/mahjong/engine";
import { transfer } from "../../../game-server/src/games/mahjong/scoring";
import { OP } from "../../../game-server/src/games/holdem/op";
import { SEND as HOLDEM_SEND } from "../../../game-server/src/messages";
import { fixtureGameContext } from "../../fixtures/game-context";
import { ZJH_OP } from "../../../game-server/src/games/zjh/messages";
import { SEND as BJ_SEND, STATE as BJ_STATE } from "../../../game-server/src/games/blackjack/messages";
import { evaluate as evaluateSgay } from "../../../game-server/src/games/sgay/hand";
import { evaluate as evaluateNiuniu } from "../../../game-server/src/games/niuniu/hand";
import { installUserCenter } from "../../../game-server/src/core/history/user-center";
import type { HoldemTable } from "../../../game-server/src/games/holdem/types";
import type { ZjhTable } from "../../../game-server/src/games/zjh/types";
import type { SgayTable } from "../../../game-server/src/games/sgay/types";
import type { BlackjackTable } from "../../../game-server/src/games/blackjack/types";
import type { NiuniuTable } from "../../../game-server/src/games/niuniu/types";
import type { SssTable } from "../../../game-server/src/games/sss/types";
import type { MahjongTable } from "../../../game-server/src/games/mahjong/types";

function checkRoomFee(item: { pump: string; profit: string; record: string }) {
  const record = JSON.parse(item.record);
  const fee = moneyToScore(item.pump);
  assert.equal(fee, record.tax ?? record.take);
  const gross = signedFinanceScore(item.profit) + fee - (record.insuranceProfit || 0);
  assert.equal(fee, Math.floor(Math.max(0, gross) / 20));
}

type SeatTables = {
  19: HoldemTable;
  24: NiuniuTable;
  25: ZjhTable;
  26: MahjongTable;
  27: SssTable;
  28: MahjongTable;
  30: MahjongTable;
  31: BlackjackTable;
  32: SgayTable;
};
type EngineTable<Type extends keyof SeatTables> = {
  [K in Type]: { type: K; engineTable: SeatTables[K] };
}[Type];

const games = loadGames(),
  configs = seedRooms();
async function fixture<Type extends keyof SeatTables>(type: Type, count?: number, patch: Record<string, unknown> = {}) {
  const game = games.byRoomType.get(type),
    row = { ...configs.find((c) => Number(c.room_type) === type), finance_level: 1, ...patch };
  const table = game.createTable(Number(row.game_room_config_id) * 10000, type, row);
  table.agentId = 7;
  count ??= table.roomRules?.gameStartNum || 2;
  const authority = seatFinanceAuthority(),
    wallet = createAuthoritativeWallet({ common: authority.common }),
    registry = createRegistry(),
    sessions = [];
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
  for (let i = 0; i < count; i++) {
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
  const messages = [],
    send = (id, data) => wallet.deliver(() => messages.push({ id, data: structuredClone(data) }));
  const io = {
    env: "prod",
    wallet,
    broadcast: send,
    send: (_ws, id, data) => send(id, data),
    sendUser: (_uid, id, data) => send(id, data),
    forEachPlayer: (fn) => sessions.forEach(fn),
    sessionFor: (uid) => sessions.find((s) => s.userId === uid),
  };
  // The catalog exposes the registry view; each room type selects the corresponding engine view.
  const engine = { type, engineTable: table } as unknown as EngineTable<Type>;
  return Object.assign({
    game,
    table,
    wallet,
    runtime,
    sessions,
    authority,
    messages,
    io,
    run: (fn) => wallet.run(fn, runtime),
  }, engine);
}

test("Jinhua repeated authoritative buy-in and post-hand stand clears the original carry each round", async () => {
  const f = await fixture(25),
    session = f.sessions[0];
  for (let cycle = 0; cycle < 12; cycle++) {
    if (cycle) {
      await f.run(() => {
        const member = f.game.sit(f.table, session, { wallet: f.wallet }, { buyIn: 0, pos: 0 });
        assert.ok(member);
        f.game.onCarryScore({
          runtime: f.runtime,
          table: f.table,
          session,
          body: { carryIn: 100 },
          io: f.io,
          send() {},
        });
        assert.equal(member.point, 10000);
      });
    }
    const member = f.table.members.find((m) => m.uid === session.userId);
    member.standAfterRound = true;
    await f.run(() => zjh.beginHand(f.io, f.engineTable));
    assert.ok(
      f.table.hand,
      JSON.stringify({
        cycle,
        members: f.table.members.map((m) => ({
          uid: m.uid,
          point: m.point,
          folded: m.folded,
          state: m.state,
        })),
        carry: f.wallet.carryRecord(session),
      }),
    );
    const actor = f.sessions.find((s) => s.userId === f.table.hand.actorUid);
    await f.run(() => zjh.onZjhAction(f.io, f.engineTable, actor, { operation: ZJH_OP.FOLD }));
    await f.run(() => f.game.afterRound({ runtime: f.runtime, table: f.table, session, io: f.io }));
    assert.equal(f.table.members.includes(member), false, "seat retained " + cycle);
    assert.equal(f.wallet.carryRecord(session), null, "carry retained " + cycle);
    assert.ok(
      f.messages.filter((m) => m.id === 9212).every((m) => Number.isFinite(m.data)),
      "post-hand balance must be numeric",
    );
    // Keep the other player's funds sufficient without changing wallet money.
    const other = f.table.members.find((m) => m.uid !== session.userId);
    if (!other)
      await f.run(() => {
        const s = f.sessions[1],
          m = f.game.sit(f.table, s, { wallet: f.wallet }, { buyIn: 0, pos: 1 });
        f.wallet.reserveCarry(s, m, f.table, 10000);
      });
  }
});

for (const type of [19, 25] as const)
  test(
    type +
      ": actual forced wagers, fold settlement and cash-out use one authoritative seat balance",
    async () => {
      const f = await fixture(type);
      installUserCenter(f.runtime);
      await f.run(() =>
        f.type === 19 ? holdem.beginHand(f.io, f.engineTable) : zjh.beginHand(f.io, f.engineTable),
      );
      assert.ok(f.authority.calls.some((c) => c.method === "bet"));
      assert.ok(f.table.hand);
      const hand = f.table.hand,
        actor = f.sessions.find((s) => s.userId === hand.actorUid);
      await f.run(() =>
        f.type === 19
          ? holdem.onTexasAction(f.io, f.engineTable, actor, { operation: OP.ABANDON, operationData: 0 })
          : zjh.onZjhAction(f.io, f.engineTable, actor, { operation: ZJH_OP.FOLD }),
      );
      assert.equal(f.table.hand, null);
      const final = f.authority.calls.find((c) => c.method === "settlement");
      assert.ok(final);
      assert.equal(final.request.mode, "NORMAL");
      assert.ok(final.request.items.every((i) => i.carry?.token));
      for (const item of final.request.items) {
        checkRoomFee(item);
        const report = JSON.parse(item.record).completedDisplayReport;
        assert.ok(report);
        assert.equal(moneyToScore(item.betAmount), report.effectiveBet);
        assert.equal(signedFinanceScore(item.profit), report.net);
      }
      for (const session of f.sessions) {
        const member = f.table.members.find((m) => m.uid === session.userId);
        assert.equal(session.wallet, f.authority.account(session.userId).balance);
        assert.equal(member.point, f.authority.account(session.userId).carry.amount);
      }
      assert.equal(
        f.sessions.reduce((sum, s) => sum + s.wallet, 0) + (f.table.taxCollected || 0),
        200000,
        "heads-up fold conserves funded money",
      );
      for (const session of f.sessions) {
        const member = f.table.members.find((m) => m.uid === session.userId),
          balance = session.wallet;
        await f.run(() => f.wallet.releaseCarry(session, member));
        assert.equal(session.wallet, balance);
        assert.equal(f.authority.account(session.userId).carry, null);
      }
      assert.ok(
        f.authority.cashCalls.every((c) =>
          c.steps.every((s) => ["reserve", "release", "renew"].includes(s.kind)),
        ),
      );
    },
  );

test("the unified settlement carries the real completed holdem report before asynchronous delivery", async () => {
  const f = await fixture(19);
  const roomReports: unknown[] = [];
  let allocations = 0;
  f.runtime.bus = { redis: { async eval() { allocations++; return ["120"]; } } };
  f.runtime.gateway = {
    writeUserCenter: () => {
      throw Error("record delivery unavailable");
    },
    writeRoomHandHistory: async (records) => {
      roomReports.push(...records);
      return { durable: true, indexed: true, stored: records.length };
    },
  };
  installUserCenter(f.runtime);
  await f.run(() => holdem.beginHand(f.io, f.engineTable));
  assert.equal(allocations, 1);
  const publicRoundId = String(f.table.roomId) + "120";
  const actor = f.sessions.find((s) => s.userId === f.table.hand.actorUid);
  await f.run(() =>
    holdem.onTexasAction(f.io, f.engineTable, actor, { operation: OP.ABANDON, operationData: 0 }),
  );
  const settlement = f.authority.calls.find((c) => c.method === "settlement");
  assert.ok(settlement);
  for (const item of settlement.request.items) {
    const data = JSON.parse(item.record),
      report = data.completedDisplayReport;
    assert.equal(moneyToScore(item.betAmount), report.effectiveBet);
    assert.equal(signedFinanceScore(item.profit), report.net);
    assert.equal(report.userId, item.userId);
    assert.equal(report.agentId, 7);
    assert.equal(report.roomId, f.table.roomId);
    assert.equal(report.roomType, 19);
    assert.equal(report.detail.publicRoundId, publicRoundId);
    assert.equal(report.detail.replay, undefined);
    assert.equal(report.detail.firstGameList, undefined);
    assert.match(report.roomInstanceId, /^[0-9a-f-]{36}$/i);
    assert.equal(report.inningId, `${report.roomInstanceId}:1`);
  }
  await f.runtime.userCenterState.writeTask;
  assert.equal(roomReports.length, 1);
  assert.equal(allocations, 1);
  assert.equal((roomReports[0] as { room: { publicRoundId: string } }).room.publicRoundId, publicRoundId);
  const [room] = roomReports as { roomInstanceId: string; inning: number; players: unknown[] }[];
  assert.equal(room.inning, 1);
  assert.equal(room.players.length, 2);
  assert.equal(f.runtime.userCenterState.outgoing.size, 0);
  assert.equal(f.runtime.userCenterState.roomOutgoing.size, 0);
});

test("AOF fixed auto wager and showdown use the original carry-bound Bet and Settlement once", async () => {
  const f = await fixture(19, 3, { play_mode: 8, aof_bet: 100, initial_bet: 0, carry_min: 100 });
  await f.run(() => holdem.beginHand(f.io, f.engineTable));
  assert.equal(f.table.hand.pot, 300);
  assert.ok(
    f.authority.calls
      .filter((c) => c.method === "bet")
      .every((c) => c.request.items.every((i) => i.amount === "1.00")),
  );
  for (let i = 0; i < 4; i++)
    await f.run(() => holdem.tickPlaying(f.io, f.engineTable, f.table.hand.aofNextAt));
  assert.equal(f.table.hand, null);
  const settlements = f.authority.calls.filter((c) => c.method === "settlement");
  assert.equal(settlements.length, 1);
  assert.ok(settlements[0].request.items.every((i) => i.betAmount === "1.00" && i.carry?.token));
  settlements[0].request.items.forEach(checkRoomFee);
  assert.equal(
    f.sessions.reduce((sum, s) => sum + s.wallet, 0) + (f.table.taxCollected || 0),
    300000,
  );
  for (const session of f.sessions) {
    const member = f.table.members.find((m) => m.uid === session.userId);
    assert.equal(member.point, f.authority.account(session.userId).carry.amount);
    assert.equal(session.wallet, f.authority.account(session.userId).balance);
  }
  assert.ok(
    f.authority.cashCalls.every((c) =>
      c.steps.every((s) => ["reserve", "release", "renew"].includes(s.kind)),
    ),
  );
});

test("actual three-public-card game settles original wagers and credits each carry once", async () => {
  const f = await fixture(32, 3);
  await f.run(() => sgay.begin(f.io, f.engineTable, 1000));
  for (let i = 0; i < 5 && f.table.hand; i++)
    await f.run(() => sgay.tick(f.io, f.engineTable, f.table.hand.deadline));
  assert.equal(f.table.hand, null);
  const finals = f.authority.calls.filter((c) => c.method === "settlement");
  assert.equal(finals.length, 1);
  finals[0].request.items.forEach(checkRoomFee);
  for (const s of f.sessions)
    assert.equal(
      f.table.members.find((m) => m.uid === s.userId).point,
      f.authority.account(s.userId).carry.amount,
    );
});

test("Sgay triple bonus extra losses are recorded as actual additional wagers before final settlement", async () => {
  const f = await fixture(32, 3);
  installUserCenter(f.runtime);
  await f.run(() => sgay.begin(f.io, f.engineTable, 1000));
  const hand = f.table.hand;
  hand.players[0].hole = [0, 13, 26];
  hand.players[0].result = evaluateSgay(hand.players[0].hole);
  for (let i = 1; i < hand.players.length; i++) {
    hand.players[i].hole = [i, 13 + i, 27 + i];
    hand.players[i].result = evaluateSgay(hand.players[i].hole);
  }
  for (let i = 0; i < 5 && f.table.hand; i++)
    await f.run(() => sgay.tick(f.io, f.engineTable, f.table.hand.deadline));
  assert.equal(f.table.hand, null);
  const final = f.authority.calls.find((c) => c.method === "settlement");
  assert.ok(final);
  for (const uid of [42, 43, 44]) {
    const bets = f.authority.calls
      .filter((c) => c.method === "bet")
      .flatMap((c) => c.request.items)
      .filter((item) => item.userId === uid)
      .reduce((n, item) => n + moneyToScore(item.amount), 0);
    const item = final.request.items.find((item) => item.userId === uid);
    assert.equal(moneyToScore(item.betAmount), bets);
    const report = JSON.parse(item.record).completedDisplayReport;
    assert.ok(report);
    assert.equal(report.effectiveBet, bets);
    assert.equal(report.net, signedFinanceScore(item.profit));
    assert.equal(
      f.table.members.find((m) => m.uid === uid).point,
      f.authority.account(uid).carry.amount,
    );
  }
  assert.ok(f.authority.calls.filter((c) => c.method === "bet").length > 3);
  assert.equal(f.sessions.reduce((n, s) => n + s.wallet, 0) + f.table.taxCollected, 300000);
});

test("actual blackjack raw-score wager settles insurance/hands into the same seat reservation", async () => {
  const f = await fixture(31, 1);
  installUserCenter(f.runtime);
  await f.run(() => blackjack.begin(f.io, f.engineTable, 1000));
  await f.run(() => blackjack.act(f.io, f.engineTable, 42, BJ_SEND.BET, { betAmount: 100 }, 1001));
  for (let i = 0; i < 80 && !f.table.hand?.settled; i++)
    await f.run(() => blackjack.tick(f.io, f.engineTable, f.table.hand.deadline));
  assert.ok(f.table.hand?.settled);
  const final = f.authority.calls.find((call) => call.method === "settlement");
  assert.ok(final);
  for (const item of final.request.items) {
    const report = JSON.parse(item.record).completedDisplayReport;
    assert.ok(report);
    assert.equal(report.effectiveBet, moneyToScore(item.betAmount));
    assert.equal(report.net, signedFinanceScore(item.profit));
  }
  assert.equal(f.table.members[0].point, f.authority.account(42).carry.amount);
});

test("blackjack player message awaits dealer PrePay inside the original wallet transaction", async () => {
  const f = await fixture(31, 1);
  const table = f.engineTable;
  const now = Date.now();
  await f.run(() => blackjack.begin(f.io, table, now));
  await f.run(() => blackjack.act(f.io, table, 42, BJ_SEND.BET, { betAmount: 100 }, now + 1));
  const hand = table.hand!;
  await f.run(() => blackjack.tick(f.io, table, hand.deadline));
  // Fix a 20 vs 17 after the real wager; the winning natural result requires PrePay.
  hand.players[0].hands[0].cards = [9, 22];
  hand.players[0].hands[0].stood = false;
  hand.dealer = [10, 6];
  hand.state = BJ_STATE.PLAYER;
  hand.turn = 0;
  hand.deadline = Date.now() + 10_000;

  await f.run(async () => {
    const result = f.game.onMessage(
      fixtureGameContext({ runtime: f.runtime, table, session: f.sessions[0], io: f.io, send() {} }),
      BJ_SEND.STAND,
      {},
    );
    const control = hand.controlTask;
    try {
      assert.ok(control, "standing on the last hand must start dealer control");
      assert.equal(typeof (result as PromiseLike<unknown>)?.then, "function");
      assert.equal(await result, true);
      assert.equal(hand.state, BJ_STATE.DEALER);
    } finally {
      await control;
    }
  });
  assert.equal(f.authority.calls.filter((call) => call.method === "prePay").length, 1);
  await f.run(() => blackjack.tick(f.io, table, hand.deadline));
  assert.equal(f.authority.calls.filter((call) => call.method === "settlement").length, 1);
  assert.equal(table.members[0].point, f.authority.account(42).carry.amount);
});

// Incident fixtures: open-reveal PrePay refused with no legal forceLose path.
// Must PrePay the natural win once only, keep the hand/inning, and never settle.
for (const type of [24, 31] as const) {
  test(`low-pool incident: room type ${type} refuses once, keeps hand, and does not re-PrePay`, async () => {
    const f = await fixture(type, 1);
    const requests: { roundId: string; payouts: string[] }[] = [];
    const messages: unknown[][] = [];
    const io = { ...f.io, log: { error: (...args: unknown[]) => messages.push(args) } };
    const invoke = f.authority.common.finance;
    const wager = type === 31 ? 1 : 0;
    const payable = type === 31 ? 0.9603 : 0;
    f.authority.common.finance = async (method, request) => {
      if (method === "prePay") {
        const payouts = request.items.map((item: { payout: string }) => item.payout);
        requests.push({ roundId: request.roundId, payouts });
        if (payouts.reduce((sum: number, value: string) => sum + Number(value), 0) - wager > payable)
          return { code: 3, success: false, reason: "INSUFFICIENT_POOL" };
      }
      return invoke(method, request);
    };
    if (f.type === 24) {
      const table = f.engineTable;
      table.members.push({ uid: 90000001, pos: 1, name: "bot", point: 10000, state: 2, bot: true });
      table.ante = 4; // Winning hand pays 5x, yielding the logged 0.20.
      await f.run(() => niuniu.begin(io, table, 1000));
      const inning = table.currentInning;
      const hand = table.hand!;
      const [human, bot] = hand.players;
      hand.stage = "show";
      hand.bankerUid = bot.uid;
      hand.bankerMultiple = 1;
      human.bet = 1;
      for (const [p, hole] of [[human, [9, 23, 8, 20, 32]], [bot, [0, 14, 2, 16, 4]]] as const) {
        p.hole = [...hole];
        p.result = evaluateNiuniu(p.hole, hand.rules, hand.laiZi);
        p.shown = true;
      }
      assert.equal(niuniu.payouts(table).get(human.uid), 20);
      await assert.rejects(f.run(() => niuniu.settle(io, table)), /INSUFFICIENT_POOL/);
      assert.ok(messages.some(([what]) => String(what).includes("no upgrade/weaken path")));
      assert.ok(table.hand, "unfunded natural win must keep the hand");
      assert.equal(table.hand!.settled, undefined);
      assert.equal(table.phase, "playing");
      assert.equal(table.currentInning, inning);
      assert.ok(table.hand!.seatRejectedPrepayOutcome);
    } else {
      const table = f.engineTable;
      const now = Date.now();
      await f.run(() => blackjack.begin(io, table, now));
      const inning = table.currentInning;
      await f.run(() => blackjack.act(io, table, 42, BJ_SEND.BET, { betAmount: 100 }, now + 1));
      const hand = table.hand!;
      await f.run(() => blackjack.tick(io, table, hand.deadline));
      hand.players[0].hands[0].cards = [0, 12]; // Natural blackjack already visible.
      hand.players[0].hands[0].stood = true;
      hand.dealer = [9, 6]; // Dealer check found no blackjack.
      hand.state = BJ_STATE.CHECK;
      hand.turn = 0;
      await assert.rejects(f.run(() => blackjack.tick(io, table, hand.deadline)), /INSUFFICIENT_POOL/);
      assert.ok(messages.some(([what]) => String(what).includes("no undealt dealer plan")));
      assert.ok(table.hand, "unfunded natural win must keep the hand");
      assert.equal(table.hand!.state, BJ_STATE.CHECK);
      assert.equal(table.currentInning, inning);
      assert.ok(table.hand!.seatRejectedPrepayOutcome);
    }
    const payout = type === 24 ? "0.19" : "2.43";
    assert.deepEqual(requests.map((r) => r.payouts), [[payout]]);
    assert.equal(f.authority.calls.filter((call) => call.method === "settlement").length, 0);
    assert.equal(f.authority.account(42).balance, type === 24 ? 100000 : 99900);
  });
}

for (const type of [19, 24, 25, 26, 27, 28, 30, 31, 32] as const) {
  test(`${type}: the game message forwards the shared partial cash-out task`, async () => {
    const f = await fixture(type, 1);
    f.table.carryMin = 9000;
    await f.run(async () => {
      const result = f.game.onMessage(
        fixtureGameContext({
          runtime: f.runtime, table: f.table, session: f.sessions[0], io: f.io, send() {},
        }),
        HOLDEM_SEND.CARRY_OUT_REQ,
        { carryOutAmount: 100 },
      );
      const task = f.table.partialCarryOutTask;
      try {
        assert.ok(task, "a valid partial cash-out must start the admission task");
        assert.equal(typeof (result as PromiseLike<unknown>)?.then, "function");
        assert.equal(await result, true);
      } finally {
        await task;
      }
    });
    assert.equal(f.authority.account(42).carry.amount, 9900);
    assert.equal(f.table.members[0].point, 9900);
    assert.equal(f.table.partialCarryOut, undefined);
  });
}

for (const type of [24, 27, 26, 28, 30] as const)
  test(
    type + ": actual net-score game records abs(profit) and transfers money only once",
    async () => {
      const f = await fixture(type);
      installUserCenter(f.runtime);
      await f.run(() => {
        if (f.type === 24) return niuniu.begin(f.io, f.engineTable, 1000);
        if (f.type === 27) return sss.begin(f.io, f.engineTable, 1000);
        return mahjong.begin(f.io, f.engineTable, 1000);
      });
      assert.ok(f.table.hand);
      assert.ok(
        f.authority.calls
          .filter((c) => c.method === "bet")
          .every((c) => c.request.items.every((item) => item.amount === "0.00")),
      );
      assert.ok(
        f.sessions.every((s) => s.wallet === 100000),
        "participant registration must not debit a fictitious wager",
      );
      if (f.type !== 24 && f.type !== 27) {
        const [from, to] = f.table.hand.players;
        const beforeFrom = from.member.point,
          beforeTo = to.member.point;
        await f.run(() => transfer([{ from, to, amount: 123 }], 5, "test transfer"));
        assert.equal(
          f.sessions[0].wallet,
          100000,
          "funded room transfers remain reserved until the complete round settles",
        );
        assert.equal(from.member.point, beforeFrom - 123);
        assert.equal(to.member.point, beforeTo + 123);
        const room = f.engineTable;
        await f.run(() => mahjong.settle(f.io, room));
      } else
        for (
          let step = 0;
          step < 10 && f.table.hand && !f.authority.calls.some((c) => c.method === "settlement");
          step++
        )
          await f.run(() => {
            const deadline = f.table.hand.deadline;
            return f.type === 24
              ? niuniu.tick(f.io, f.engineTable, deadline)
              : sss.tick(f.io, f.engineTable, deadline);
          });
      const settlements = f.authority.calls.filter((c) => c.method === "settlement");
      assert.equal(settlements.length, 1);
      assert.equal(settlements[0].request.mode, "SEAT_NET");
      for (const item of settlements[0].request.items) {
        checkRoomFee(item);
        const effective = moneyToScore(item.betAmount),
          net = signedFinanceScore(item.netScore);
        assert.equal(effective, Math.abs(net));
        const report = JSON.parse(item.record).completedDisplayReport;
        assert.ok(report);
        assert.equal(report.effectiveBet, effective);
        assert.equal(report.net, net);
        const session = f.sessions.find((s) => s.userId === item.userId),
          member = f.table.members.find((m) => m.uid === item.userId);
        assert.equal(
          session.wallet,
          100000 + net,
          "effective bet statistics cannot be debited as money",
        );
        assert.equal(member.point, 10000 + net);
        assert.equal(member.point, f.authority.account(item.userId).carry.amount);
      }
    },
  );

test("mid-hand carry top-ups are not winnings and net transfers survive distinct business actions", async () => {
  const f = await fixture(28);
  await f.run(() => mahjong.begin(f.io, f.engineTable, 1000));
  const [from, to] = f.table.hand.players,
    session = f.sessions.find((s) => s.userId === from.uid);
  const before = from.member.point;
  await f.run(() => f.wallet.reserveCarry(session, from.member, f.table, 500));
  assert.equal(from.member.point, before + 500);
  assert.equal(session.wallet, 100000);
  await f.run(() => transfer([{ from, to, amount: 200 }], 5, "test"));
  await f.run(() => transfer([{ from: to, to: from, amount: 50 }], 5, "test"));
  assert.equal(session.wallet, 100000);
  await f.run(() => mahjong.settle(f.io, f.engineTable));
  const final = f.authority.calls.find((c) => c.method === "settlement"),
    item = final.request.items.find((i) => i.userId === from.uid),
    net = signedFinanceScore(item.netScore);
  assert.equal(session.wallet, 100000 + net);
  assert.equal(from.member.point, 10500 + net);
  const walletBalance = session.wallet;
  await f.run(() => f.wallet.releaseCarry(session, from.member));
  assert.equal(
    session.wallet,
    walletBalance,
    "releasing reserved chips must not pay the top-up or winnings twice",
  );
});

test("the final settlement and immediate release of a departing funded seat preserve operation order", async () => {
  const f = await fixture(19);
  await f.run(() => holdem.beginHand(f.io, f.engineTable));
  const actor = f.sessions.find((s) => s.userId === f.table.hand.actorUid),
    member = f.table.members.find((m) => m.uid === actor.userId);
  await f.run(() => {
    holdem.onTexasAction(f.io, f.engineTable, actor, { operation: OP.ABANDON, operationData: 0 });
    f.wallet.releaseCarry(actor, member);
  });
  assert.equal(f.authority.account(actor.userId).carry, null);
  const item = f.authority.calls
    .find((c) => c.method === "settlement")
    .request.items.find((i) => i.userId === actor.userId);
  assert.equal(actor.wallet, 100000 + signedFinanceScore(item.profit));
});

test("insured showdown reserves the exact net credit and never taxes the insurance payout", async () => {
  const f = await fixture(19, 2);
  const table = f.engineTable;
  await f.run(() => holdem.beginHand(f.io, table));
  const hand = table.hand!;
  const [actor, other] = hand.participants!;
  const boardAt = actor.hole.length + other.hole.length;
  const river = hand.deck[boardAt + 7];
  hand.board = [1, 2, 3, 5].map((offset) => hand.deck[boardAt + offset]);
  hand.deckPos = boardAt + 6;
  hand.street = "BET_TURN";
  hand.deadline = Date.now() + 15000;
  const offer = { outs: [river], odds: 6, fullPool: 20, baoBen: 20 };
  hand.insurance = {
    offers: new Map([[actor.uid, offer], [other.uid, offer]]),
    purchases: new Map(), resolved: new Set(), announced: true,
  };
  const session = f.sessions.find((s) => s.userId === actor.uid)!;
  await f.run(() => holdem.onTexasInsurance(f.io, table, session, {
    amount: 20, mainIndex: 1, mainPool: 20,
  }));
  assert.equal(hand.insurance.purchases.size, 1);
  hand.board.push(river);
  hand.deckPos = boardAt + 8;
  hand.street = "BET_RIVER";
  actor.streetBet = other.streetBet = hand.currentBet = 0;
  hand.actorUid = actor.uid;
  hand.acted = new Set([other.uid]);
  await f.run(() => holdem.onTexasAction(f.io, table, session, { operation: OP.PASS }));
  const reservations = f.authority.calls.filter((call) => call.method === "prePay");
  const settlements = f.authority.calls.filter((call) => call.method === "settlement");
  assert.equal(reservations.length, 1);
  assert.equal(settlements.length, 1);
  for (const item of settlements[0].request.items) {
    checkRoomFee(item);
    const reserved = reservations[0].request.items.find((r) => r.userId === item.userId);
    assert.equal(reserved.payout, item.payout);
    if (item.userId === actor.uid) {
      assert.equal(JSON.parse(item.record).insuranceProfit, 120);
      assert.equal(moneyToScore(item.betAmount), actor.totalBet + 20);
    }
    assert.equal(f.authority.account(item.userId).balance, 100000 + signedFinanceScore(item.profit));
  }
});

for (const trigger of ["message", "timeout"] as const) {
  test(`holdem river ${trigger} awaits late-win settlement inside the original wallet transaction`, async () => {
    const f = await fixture(19, 2);
    const table = f.engineTable;
    await f.run(() => holdem.beginHand(f.io, table));
    const hand = table.hand!;
    const [actor, other] = hand.participants!;
    // Reach a river check without changing already accepted blind wagers.
    const boardAt = actor.hole.length + other.hole.length;
    hand.board = [1, 2, 3, 5, 7].map((offset) => hand.deck[boardAt + offset]!);
    hand.deckPos = boardAt + 8;
    hand.street = "BET_RIVER";
    hand.currentBet = 0;
    actor.streetBet = other.streetBet = 0;
    hand.actorUid = actor.uid;
    hand.acted = new Set([other.uid]);
    const session = f.sessions.find((candidate) => candidate.userId === actor.uid)!;

    await f.run(async () => {
      const action = trigger === "message"
        ? f.game.onMessage(
            fixtureGameContext({ runtime: f.runtime, table, session, io: f.io, send() {} }),
            HOLDEM_SEND.DZPK_SEND_ACTION,
            { uid: actor.uid, operation: OP.PASS, operationData: 0 },
          )
        : holdem.tickPlaying(f.io, table, hand.deadline);
      const showdown = hand.controlTask;
      try {
        assert.ok(showdown, "must reach asynchronous showdown");
        assert.equal(typeof (action as PromiseLike<unknown>)?.then, "function");
        await action;
        assert.equal(table.hand, null, "the caller must await the complete showdown");
      } finally {
        // Don't leak a detached rejection when a broken caller fails the assertion.
        await showdown;
      }
    });

    assert.equal(table.hand, null);
    assert.equal(f.authority.calls.filter((call) => call.method === "settlement").length, 1);
    for (const member of table.members) {
      assert.equal(member.point, f.authority.account(member.uid).carry.amount);
    }
  });
}

test("niuniu deadline tick returns the original settlement task to the wallet", async () => {
  const f = await fixture(24, 2);
  const table = f.engineTable;
  await f.run(() => niuniu.begin(f.io, table, 1000));
  for (let step = 0; step < 6 && table.hand?.stage !== "show"; step++) {
    const hand = table.hand!;
    await f.run(() => niuniu.tick(f.io, table, Math.max(hand.deadline, hand.earliest)));
  }
  const hand = table.hand!;
  assert.equal(hand.stage, "show");
  await f.run(async () => {
    const task = niuniu.tick(f.io, table, Math.max(hand.deadline, hand.earliest));
    const original = hand.controlTask;
    try {
      assert.ok(original, "the show deadline must start asynchronous settlement");
      assert.equal(task, original, "the room tick must not detach the wallet task");
      await task;
      assert.equal(table.hand, null);
    } finally {
      await original;
    }
  });
  const settlements = f.authority.calls.filter((call) => call.method === "settlement");
  assert.equal(settlements.length, 1);
  for (const member of table.members) assert.equal(member.point, f.authority.account(member.uid).carry.amount);
});

test("zjh forced departure leaves settlement to the managed tick and releases the original carry", async () => {
  const f = await fixture(25, 2);
  const table = f.engineTable;
  await f.run(() => zjh.beginHand(f.io, table));
  const session = f.sessions.find((s) => s.userId === table.hand!.actorUid)!;
  await f.run(() => f.game.onLeave(
    fixtureGameContext({ runtime: f.runtime, table, session, io: f.io, send() {} }),
  ));
  assert.ok(table.hand, "synchronous departure must not start detached settlement");
  assert.equal(table.hand.controlTask, undefined);
  assert.ok(!table.members.some((member) => member.uid === session.userId));
  await f.run(() => zjh.tickPlaying(f.io, table, table.hand!.deadline));
  assert.equal(f.authority.calls.filter((c) => c.method === "settlement").length, 1);
  assert.equal(table.hand, null);
  await f.run(() => f.game.afterRound({ runtime: f.runtime, table: f.table, io: f.io }));
  assert.equal(f.authority.account(session.userId).carry, null);
});

test("zjh opening all-ins commit their antes before the managed showdown tick", async () => {
  const f = await fixture(25, 2);
  const table = f.engineTable;
  table.ante = table.members[0].point;
  await f.run(async () => {
    zjh.beginHand(f.io, table);
    const task = table.hand?.controlTask;
    try {
      assert.equal(task, undefined, "no showdown task until the ante transaction commits");
    } finally {
      await task;
    }
  });
  assert.ok(table.hand);
  assert.equal(f.authority.calls.filter((call) => call.method === "settlement").length, 0);
  assert.equal(f.authority.calls.filter((call) => call.method === "bet").length, 2);
  await f.run(() => zjh.tickPlaying(f.io, table));
  assert.equal(table.hand, null);
  assert.equal(f.authority.calls.filter((call) => call.method === "settlement").length, 1);
  for (const member of table.members) assert.equal(member.point, f.authority.account(member.uid).carry.amount);
});

test("a committed SEAT_NET timeout retries the original settlement without another transfer", async () => {
  const f = await fixture(24);
  await f.run(() => niuniu.begin(f.io, f.engineTable, 1000));
  const invoke = f.authority.common.finance;
  let lost = false;
  f.authority.common.finance = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "settlement" && !lost) {
      lost = true;
      throw Object.assign(new Error("lost acknowledgment"), { code: 4 });
    }
    return result;
  };
  for (let step = 0; step < 10 && f.table.hand; step++)
    await f.run(() => niuniu.tick(f.io, f.engineTable, f.table.hand.deadline));
  const commands = f.authority.calls.filter((c) => c.method === "settlement");
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0].request, commands[1].request);
  assert.ok(f.authority.calls.some((c) => c.method === "getRoundFinanceState"));
  for (const item of commands[0].request.items)
    assert.equal(
      f.authority.account(item.userId).balance,
      100000 + signedFinanceScore(item.netScore),
    );
});

for (const type of [19, 24] as const) {
  test("reconnect retains one real carry and the in-flight seat book for " + type, async () => {
    const f = await fixture(type, 2);
    await f.run(() => f.type === 19
      ? holdem.beginHand(f.io, f.engineTable)
      : niuniu.begin(f.io, f.engineTable));
    const original = f.sessions[0];
    const seat = f.table.members.find((m) => m.uid === original.userId);
    const table = f.table as unknown as SeatDepartureTable;
    const book = f.table.hand.lotterySeatBooks.get(original.userId);
    const points = seat.point;
    const before = f.wallet.carryRecord(original);
    assert.ok(before);
    assert.equal(retainDisconnectedSeat(table, original), true);
    const replacement: PlayerSession = {
      userId: original.userId, agentId: 7, currency: "CNY", authenticated: true,
      roomId: f.table.roomId, gameId: f.game.id,
    };
    await f.wallet.load(replacement);
    const previousBets = f.authority.calls.filter((c) => c.method === "bet").length;
    await f.run(() => {
      assert.equal(resumeSeat(table, replacement, "invalid"), false);
      assert.equal(resumeSeat(table, { ...replacement, currency: "USD" }, before.token), false);
      assert.equal(book.session, original);
      assert.equal(resumeSeat(table, replacement, before.token), true);
      assert.equal(book.session, replacement);
      assert.equal(seat.point, points);
    });
    f.sessions[0] = replacement;
    assert.equal(f.wallet.carryRecord(replacement)?.token, before.token);
    assert.equal(f.authority.calls.filter((c) => c.method === "bet").length, previousBets);
    if (f.type === 19) {
      const actor = f.sessions.find((s) => s.userId === f.table.hand.actorUid);
      await f.run(() => holdem.onTexasAction(f.io, f.engineTable, actor, { operation: OP.ABANDON }));
    } else {
      const room = f.engineTable;
      for (let i = 0; room.hand && i < 20; i++)
        await f.run(() => niuniu.tick(f.io, room, room.hand!.deadline));
    }
    assert.equal(f.authority.calls.filter((c) => c.method === "settlement").length, 1);
    assert.equal(seat.point, f.authority.account(original.userId).carry.amount);
    assert.equal(replacement.wallet, f.authority.account(original.userId).balance);
  });
}
