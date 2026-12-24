import type { RoomConfig, PlayerSession, GameRuntime } from "../../../shared/types";
import type { FinanceResponse } from "../../../game-server/src/wallet/types";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import assert from "node:assert/strict";
import { loadGames } from "../../../game-server/src/games/catalog";
import { seedRooms } from "../../../cache/rpc/seed";
import { createRegistry, findConfig } from "../../../game-server/src/registry";
import { createHandler } from "../../../game-server/src/create-handler";
import { loadEnv } from "../../../shared/rpc/env";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import {
  createRoundFinance,
  scoreToMoney,
  moneyToScore,
} from "../../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes";
import { SEND, PUSH } from "../../../game-server/src/messages";
import { installUserCenter } from "../../../game-server/src/core/history/user-center";
import { flushFairProof } from "../../../game-server/src/core/fair/fair-code";

const games = await loadGames(),
  configs = seedRooms();
async function fixture(game) {
  const cfg: RoomConfig = {
    ...configs.find((row) => game.roomTypes.includes(Number(row.room_type))),
    finance_level: 1,
  };
  const balances = new Map<any, any>([[42, 1000000]]),
    accepted = new Map(),
    calls = [],
    events = [];
  let digest = 0,
    revision = 0;
  const common = {
    async cashRead(account) {
      return { ...account, balance: balances.get(account.userId), revision, carry: null, ttlMs: 0 };
    },
    async cashApply() {
      assert.fail("A Lottery wager or payout must never also use cashApply");
    },
    async finance(method, request): Promise<FinanceResponse> {
      calls.push({ method, request: structuredClone(request) });
      events.push("rpc:" + method);
      const base = { code: 0, roundId: request.roundId };
      if (method === "bet")
        return {
          ...base,
          state: "BETTING",
          betDigest: "digest-" + ++digest,
          items: request.items.map((item) => {
            if (!accepted.has(item.betId)) {
              accepted.set(item.betId, item);
              balances.set(item.userId, balances.get(item.userId) - moneyToScore(item.amount));
              revision++;
            }
            return {
              code: 0,
              accepted: true,
              betId: item.betId,
              userId: item.userId,
              currency: scoreToMoney(balances.get(item.userId)),
            };
          }),
        };
      if (method === "cancelBet") {
        let refund = 0;
        for (const [key, item] of accepted)
          if (item.userId === request.userId) {
            refund += moneyToScore(item.amount);
            accepted.delete(key);
          }
        balances.set(request.userId, balances.get(request.userId) + refund);
        revision++;
        return {
          ...base,
          success: true,
          state: "BETTING",
          refundAmount: scoreToMoney(refund),
          currency: scoreToMoney(balances.get(request.userId)),
          betRevision: "1",
          betDigest: "cancel-digest",
        };
      }
      if (method === "prePay")
        return {
          ...base,
          success: true,
          state: "RESERVED",
          reservationId: "res-test",
          expiresAt: String(Math.floor(Date.now() / 1000) + 60),
          betDigest: request.betDigest,
          outcomeHash: request.outcomeHash,
        };
      if (method === "settlement")
        return {
          ...base,
          state: "SETTLED",
          settlementId: request.settlementId,
          items: request.items.map((item) => {
            balances.set(item.userId, balances.get(item.userId) + moneyToScore(item.payout));
            revision++;
            return {
              userId: item.userId,
              code: 0,
              currency: scoreToMoney(balances.get(item.userId)),
            };
          }),
        };
      assert.fail("unexpected financial call " + method);
    },
  };
  const wallet = createAuthoritativeWallet({ common }),
    registry = createRegistry(),
    session: PlayerSession = { userId: 42, agentId: 7, currency: "CNY", authenticated: true };
  await wallet.load(session);
  registry.bind({}, session);
  const table = game.createTable(
    Number(cfg.game_room_config_id) * 10000 + Number(cfg.room_index || 0),
    cfg.room_type,
    cfg,
  );
  table.agentId = 7;
  registry.setTable(table.roomId, table, 7, game.id);
  wallet.configureLottery(
    createRoundFinance(common, {
      routes: createGameRouteIndex([
        {
          gameType: cfg.game_type,
          roomType: cfg.room_type,
          number: cfg.game_number,
          symbol: "test-" + game.id,
          state: 1,
          isFrozen: 0,
        },
      ]),
    }),
    [cfg.room_type],
  );
  const messages = [],
    send = (id, payload) =>
      wallet.deliver(() => {
        events.push("message:" + id);
        messages.push({ id, payload });
      });
  const io = {
    env: "prod",
    wallet,
    async writeFairProof() {},
    send: (_ws, id, payload) => send(id, payload),
    broadcast: send,
    sendUser: (_uid, id, payload) => send(id, payload),
    forEachPlayer: (fn) => fn(session),
    sessionFor: () => session,
  };
  const runtime: GameRuntime = {
    env: "prod",
    registry,
    wallet,
    configs: [cfg],
    log: { error() {} },
  };
  installUserCenter(runtime);
  const ctx = { table, session, wallet, io, runtime, send };
  await wallet.run(
    () =>
      game.onMessage(ctx, SEND.ENTER, {
        roomId: table.roomId,
        roomType: table.roomType,
        vipTableMode: 1,
      }),
    runtime,
  );
  if (game.engine?.beginRound) await wallet.run(() => game.engine.beginRound(io, table), runtime);
  if (game.engine?.prepareHand && !table.preparedHand)
    await wallet.run(() => game.engine.prepareHand(io, table), runtime);
  await flushFairProof(table);
  table.state = game.engine?.PHASE?.BETTING ?? game.betState();
  table.phaseEndsAt = Date.now() + 60000;
  const options = game.betOptions(table),
    area = options.areas.find((row) => row.odds > 0) || options.areas[0];
  return {
    game,
    table,
    session,
    wallet,
    runtime,
    ctx,
    calls,
    messages,
    balances,
    common,
    events,
    amount: options.minBet,
    area: area.areaId,
    bet: () =>
      wallet.run(
        () =>
          game.placeBet(ctx, {
            roomId: table.roomId,
            roomType: table.roomType,
            params: [{ areaId: area.areaId, total: options.minBet }],
          }),
        runtime,
      ),
  };
}
for (const game of games.list.filter((game) => game.kind === "hundred"))
  test("actual " + game.id + " wager exclusively commits through Lottery", async () => {
    const f = await fixture(game),
      before = f.session.wallet;
    assert.equal(await f.bet(), true);
    const factor = f.table.hand?.betReserveFactor || f.table.config.betBalanceFactor || 1;
    assert.equal(f.session.wallet, before - f.amount * factor);
    assert.equal(f.balances.get(42), f.session.wallet);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].method, "bet");
    assert.equal(f.calls[0].request.gameId, f.table.cfg.game_number);
    assert.equal(
      f.messages.filter((m) => m.payload?.code === 0 && m.payload?.myBets?.length).length,
      1,
    );
  });

async function reveal(f) {
  if (f.game.engine.applyCycle)
    await f.wallet.run(() => f.game.engine.applyCycle(f.ctx.io, f.table, 4), f.runtime);
  else
    for (let step = 0; step < 5 && !f.calls.some((call) => call.method === "prePay"); step++)
      await f.wallet.run(
        () => f.game.engine.tick(f.ctx.io, f.table, f.table.phaseEndsAt + 1, f.ctx),
        f.runtime,
      );
}
for (const game of games.list.filter((game) => game.kind === "hundred"))
  test(
    "actual " + game.id + " reserves before publishing cards and settles the same outcome",
    async () => {
      const f = await fixture(game);
      await f.bet();
      f.events.length = 0;
      await reveal(f);
      assert.equal(f.calls.filter((call) => call.method === "prePay").length, 1);
      const revealIndex = f.events.indexOf("message:" + PUSH.SHOWDOWN_POKERS);
      assert.ok(
        revealIndex > f.events.indexOf("rpc:prePay"),
        "client sees final cards only after confirmed reservation",
      );
      if (game.engine.applyCycle)
        await f.wallet.run(() => game.engine.applyCycle(f.ctx.io, f.table, 6), f.runtime);
      else await f.wallet.run(() => game.engine.settleRound(f.ctx), f.runtime);
      assert.equal(
        f.calls.filter((call) => call.method === "prePay").length,
        1,
        "settlement reuses the reserved outcome",
      );
      const reservation = f.calls.find((call) => call.method === "prePay"),
        settlement = f.calls.find((call) => call.method === "settlement");
      assert.equal(reservation.request.outcomeHash, settlement.request.outcomeHash);
      const report = JSON.parse(
        settlement.request.items.find((item) => item.userId === 42).record,
      ).completedDisplayReport;
      assert.ok(report, "accepted financial result must retain the actual display report");
      assert.equal(report.agentId, 7);
      assert.equal(report.userId, 42);
      assert.equal(report.roomId, f.table.roomId);
      const finalItem = settlement.request.items.find((item) => item.userId === 42),
        acceptedBets = f.table.playerBets.get(42) || [],
        actualBetScore = acceptedBets.reduce((sum, bet) => sum + bet.total, 0),
        settlementRecord = JSON.parse(finalItem.record),
        netScore = Math.round(Number(finalItem.profit) * 100),
        reserveFactor = f.table.roomType === 52 ? 10 : 1;
      assert.ok(Number.isSafeInteger(report.effectiveBet));
      assert.equal(report.effectiveBet, actualBetScore);
      assert.equal(scoreToMoney(report.effectiveBet), scoreToMoney(actualBetScore));
      assert.equal(report.net, netScore);
      assert.equal(moneyToScore(finalItem.betAmount), actualBetScore * reserveFactor);
      assert.equal(moneyToScore(finalItem.payout), actualBetScore * reserveFactor + netScore);
      assert.ok(
        Number.isSafeInteger(settlementRecord.net) || Number.isSafeInteger(settlementRecord.realScore),
        "game settlement records its integer score result",
      );
      assert.equal(f.session.wallet, f.balances.get(42));
    },
  );

for (const game of games.list.filter((game) => game.kind === "hundred"))
  test(`${game.id} rejects wagers at the deadline and during settlement before any Lottery RPC`, async () => {
    const f = await fixture(game), balance = f.session.wallet;
    f.table.phaseEndsAt = Date.now();
    assert.equal(await f.bet(), false);
    f.table.state = game.engine.PHASE?.SETTLING ?? 6;
    f.table.phaseEndsAt = Date.now() + 60000;
    assert.equal(await f.bet(), false);
    assert.equal(f.table.playerBets.size, 0);
    assert.equal(f.session.wallet, balance);
    assert.deepEqual(f.calls, []);
  });

test("reveal and payout wait for both wager receipts, including the last delayed reply", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  const invoke = f.common.finance;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let bets = 0;
  f.common.finance = async (...args) => {
    const response = await invoke(...args);
    if (args[0] === "bet" && ++bets === 2) {
      entered.resolve();
      await release.promise;
    }
    return response;
  };
  const first = f.bet(), second = f.bet();
  await entered.promise;
  const inning = f.table.inning, state = f.table.state;
  f.table.phaseEndsAt = Date.now() - 1;
  const clock = () => f.wallet.run(() => f.game.engine.tick(f.ctx.io, f.table, f.table.phaseEndsAt + 1, f.ctx), f.runtime);
  const finishing = Promise.all([clock(), clock(), clock()]).then(async () => {
    if (!f.calls.some((c) => c.method === "prePay")) await reveal(f);
    if (!f.calls.some((c) => c.method === "settlement"))
      await f.wallet.run(() => f.game.engine.settleRound(f.ctx), f.runtime);
  });
  try {
    await nextTurn();
    assert.deepEqual(f.calls.map((c) => c.method), ["bet", "bet"]);
    assert.equal(f.table.inning, inning);
    assert.equal(f.table.state, state);
    assert.equal(f.messages.filter((m) => m.payload?.code === 0 && m.payload?.myBets?.length).length, 1);
    assert.ok(!f.events.includes("message:" + PUSH.SHOWDOWN_POKERS));
  } finally {
    release.resolve();
  }
  await Promise.all([first, second, finishing]);
  // Pool control may ask getPoolControlDecision before PrePay on arcade/bairen reveals.
  assert.deepEqual(
    f.calls.map((c) => c.method).filter((method) => method !== "getPoolControlDecision"),
    ["bet", "bet", "prePay", "settlement"],
  );
  assert.equal(f.calls.at(-1).request.betDigest, "digest-2");
});

test("unknown first wager reports failure without locking the player account", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  const invoke = f.common.finance;
  f.common.finance = async (...args) => {
    if (args[0] === "bet") await invoke(...args); // Committed, but its reply is lost.
    throw Object.assign(new Error("unreachable"), { code: 14 });
  };
  await assert.rejects(f.bet(), { code: "FINANCE_CONFIRMATION_REQUIRED" });
  assert.equal(f.table.playerBets.size, 1);
  f.common.finance = invoke;
  await f.wallet.run(() => f.wallet.guardCashTable(f.table), f.runtime);
  assert.deepEqual(f.calls.map((c) => c.method), ["bet"]);
});

test("definitively rejected first wager does not pause the table", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  const invoke = f.common.finance;
  f.common.finance = async (method, request) => ({
    code: 0, state: "BETTING", roundId: request.roundId, betDigest: "no-bets",
    items: request.items.map((item) => ({ ...item, accepted: false, code: 8 })),
  });
  await assert.rejects(f.bet(), { code: "FINANCE_WAGER_REJECTED" });
  f.common.finance = invoke;
  assert.equal(await f.bet(), true);
  await reveal(f);
  assert.deepEqual(
    f.calls.map((c) => c.method).filter((method) => method !== "getPoolControlDecision"),
    ["bet", "prePay"],
  );
});

test("a later rejection cannot erase an earlier committed wager in the same wallet action", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  const invoke = f.common.finance;
  f.common.finance = async (method, request) => f.calls.length === 0
    ? invoke(method, request)
    : { code: 0, state: "BETTING", roundId: request.roundId, betDigest: "digest-1",
        items: request.items.map((item) => ({ ...item, accepted: false, code: 8 })) };
  await assert.rejects(f.wallet.run(async () => {
    await f.bet();
    await f.bet();
  }, f.runtime), { code: "FINANCE_WAGER_REJECTED" });
  assert.equal(f.table.playerBets.size, 1);
  await f.wallet.run(() => f.wallet.guardCashTable(f.table), f.runtime);
});

test("insufficient pool forces PLAYER_LOSE reveal; settlement still blocked without reservation", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  await f.bet();
  f.events.length = 0;
  const invoke = f.common.finance;
  f.common.finance = async (method, request, ...rest) => {
    if (method === ("prePay" as any)) {
      f.calls.push({ method, request: structuredClone(request) });
      f.events.push("rpc:" + method);
      return { code: 8, success: false, reason: "INSUFFICIENT_POOL" } as any;
    }
    return invoke(method, request, ...rest);
  };
  // PrePay once: failure switches to lose and still publishes; no second PrePay.
  await reveal(f);
  assert.equal(f.events.includes("message:" + PUSH.SHOWDOWN_POKERS), true);
  assert.equal(f.calls.filter((call) => call.method === "prePay").length, 1);
  assert.equal(
    f.calls.some((call) => call.method === "settlement"),
    false,
  );
});

test("actual wheel game wager, cancellation and zero/winning settlement use one financial lifecycle", async () => {
  const game = games.list.find((game) => game.id === "arcade-bcbm"),
    f = await fixture(game),
    original = f.session.wallet;
  assert.ok(game?.kind === "hundred");
  await f.bet();
  await f.wallet.run(
    () =>
      game.engine.cancelBets(f.ctx, {
        roomId: f.table.roomId,
        roomType: f.table.roomType,
        areaIds: [f.area],
      }),
    f.runtime,
  );
  assert.equal(f.session.wallet, original);
  await f.bet();
  // Direct settleRound skips open-reveal PrePay. This fixture bets area 1 while
  // the natural wheel result usually excludes it → zero payout, so settlement
  // may skip the second PrePay (product: only positive payout still PrePays).
  const winning = f.table.hand.winningAreas.includes(f.area);
  await f.wallet.run(() => game.engine.settleRound(f.ctx), f.runtime);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    winning
      ? ["bet", "cancelBet", "bet", "prePay", "settlement"]
      : ["bet", "cancelBet", "bet", "settlement"],
  );
  assert.equal(f.session.wallet, f.balances.get(42));
  assert.equal(f.table.hand.settled, true);
  const final = f.session.wallet;
  await f.wallet.run(() => game.engine.settleRound(f.ctx), f.runtime);
  assert.equal(f.session.wallet, final);
  assert.equal(f.calls.filter((c) => c.method === "settlement").length, 1);
});

test("wheel positive-payout settlement still PrePays before settlement", async () => {
  const game = games.list.find((game) => game.id === "arcade-bcbm"),
    f = await fixture(game);
  assert.ok(game?.kind === "hundred");
  // Force a win on the wagered area so settlement cannot take the zero-payout skip.
  f.table.hand.winningAreas = [f.area, ...(f.table.hand.winningAreas || [])].filter(
    (id, index, all) => all.indexOf(id) === index,
  );
  await f.bet();
  await f.wallet.run(() => game.engine.settleRound(f.ctx), f.runtime);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ["bet", "prePay", "settlement"],
  );
  assert.equal(
    f.calls.some((c) => c.method === "prePay" && c.request.replaceReservationId),
    false,
    "positive payout must not send replaceReservationId",
  );
  assert.equal(f.table.hand.settled, true);
});

test("staged payouts cannot emit success without a complete Lottery settlement", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm")),
    before = f.session.wallet;
  await assert.rejects(
    () =>
      f.wallet.run(() => {
        f.wallet.credit(f.session, 100, { finance: { kind: "payout", table: f.table, round: {} } });
        f.wallet.deliver(() => assert.fail("unconfirmed payout leaked to client"));
      }, f.runtime),
    (e: any) => e.code === "FINANCE_SETTLEMENT_MISSING",
  );
  assert.equal(f.session.wallet, before);
  assert.equal(f.balances.get(42), before);
  assert.equal(f.calls.length, 0);
});

test("cash and Lottery cannot mutate money in one action; no external write happens before rejection", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm")),
    before = f.session.wallet;
  await assert.rejects(
    () =>
      f.wallet.run(() => {
        f.game.placeBet(f.ctx, {
          roomId: f.table.roomId,
          roomType: f.table.roomType,
          params: [{ areaId: f.area, total: f.amount }],
        });
        f.wallet.debit(f.session, 1);
      }, f.runtime),
    (e: any) => e.code === "FINANCE_ACTION_UNSUPPORTED",
  );
  assert.equal(f.calls.length, 0);
  assert.equal(f.session.wallet, before);
  assert.equal(f.table.playerBets.size, 1);
});

test("missing pool levels and financial provider changes cannot silently route writes", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  f.table.cfg.finance_level = null;
  await assert.rejects(
    () => f.bet(),
    (e: any) => e.code === "FINANCE_LEVEL_MISSING",
  );
  assert.equal(f.calls.length, 0);
  assert.throws(
    () => f.wallet.configureLottery(f.wallet.lottery, [58]),
    /switch financial providers/,
  );
  assert.equal(
    f.wallet.lotteryFor({ roomType: 19 }),
    null,
    "ordinary cash tables retain their original provider",
  );
});

test("Lottery balance corruption is reported without locking a later independent operation", async () => {
  const f = await fixture(games.list.find((game) => game.id === "arcade-bcbm"));
  const invoke = f.common.finance;
  f.common.finance = async (...args) => {
    const result = await invoke(...args);
    if (args[0] === "bet") f.balances.set(42, f.balances.get(42) + 1);
    return result;
  };
  await assert.rejects(
    () => f.bet(),
    (e: any) => e.code === "FINANCE_BALANCE_MISMATCH",
  );
  f.common.finance = invoke;
  await f.wallet.run(() => f.wallet.guardCashTable(f.table), f.runtime);
  assert.equal(await f.bet(), true);
  assert.equal(f.calls.filter((call) => call.method === "bet").length, 2);
});
