import type { RoomConfig, GameRuntime, PlayerSession } from "../../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { seatFinanceAuthority } from "../../fixtures/seat-finance-authority";
import { loadGames } from "../../../game-server/src/games/catalog";
import { seedRooms } from "../../../cache/rpc/seed";
import { createRegistry } from "../../../game-server/src/registry";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { createRoundFinance, moneyToScore } from "../../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes";
import * as bankers from "../../../game-server/src/core/hundred/banker";
import { installUserCenter } from "../../../game-server/src/core/history/user-center";
import { hundredWalletContext } from "../../../game-server/src/core/robot/robot";
import { flushFairProof } from "../../../game-server/src/core/fair/fair-code";
import { PUSH, SEND } from "../../../game-server/src/messages";

const games = await loadGames(),
  configs = seedRooms();
for (const { type, robotBettor } of [
  { type: 58, robotBettor: false },
  { type: 59, robotBettor: false },
  { type: 58, robotBettor: true },
  { type: 59, robotBettor: true },
])
  test(
    type +
      (robotBettor ? ": sole human banker settles against a robot bettor" : ": human banker and bettor settle together") +
      ", down-bank releases collateral once",
    async () => {
      const game = games.byRoomType.get(type),
        cfg: RoomConfig = {
          ...configs.find((r) => Number(r.room_type) === type && Number(r.play_mode || 0) === 0),
          finance_level: 1,
        };
      assert.ok(game?.kind === "hundred");
      const table = game.createTable(Number(cfg.game_room_config_id) * 10000, type, cfg);
      table.agentId = 7;
      const authority = seatFinanceAuthority(),
        registry = createRegistry(),
        wallet = createAuthoritativeWallet({ common: authority.common });
      const runtime: GameRuntime = {
        env: "prod",
        registry,
        wallet,
        config: { finance: { banker_net_room_types: [type] } } as any,
        log: { error() {} },
      };
      registry.setTable(table.roomId, table, 7, game.id);
      wallet.configureLottery(
        createRoundFinance(authority.common, {
          routes: createGameRouteIndex([
            {
              gameType: cfg.game_type,
              roomType: type,
              number: cfg.game_number,
              symbol: "bank-" + type,
              state: 1,
              isFrozen: 0,
            },
          ]),
        }),
        [type],
        runtime,
      );
      installUserCenter(runtime);
      const sessions = new Map(),
        messages = [];
      for (const uid of [42, 43]) {
        if (robotBettor && uid === 43) {
          sessions.set(uid, { userId: uid, bot: true, wallet: 1000000 });
          continue;
        }
        authority.add(uid, 1000000);
        const session: PlayerSession = {
          userId: uid,
          agentId: 7,
          currency: "CNY",
          authenticated: true,
          roomId: table.roomId,
          gameId: game.id,
        };
        registry.bind({}, session);
        sessions.set(uid, session);
        await wallet.load(session);
      }
      const send = (id, payload) =>
        wallet.deliver(() => messages.push({ id, payload: structuredClone(payload) }));
      const io = {
        env: "prod",
        wallet,
        async writeFairProof() {},
        broadcast: send,
        send: (_ws, id, data) => send(id, data),
        sendUser: (_uid, id, data) => send(id, data),
        sessionFor: (uid) => sessions.get(uid),
        forEachPlayer: (fn) => sessions.forEach(fn),
      };
      const run = (fn) => wallet.run(fn, runtime),
        ctx = (uid) => ({ table, session: sessions.get(uid), io, wallet, runtime, send });
      await run(() => game.engine.applyCycle(io, table, 0));
      await flushFairProof(table);
      for (const bankerType of [1, 2])
        await run(() =>
          bankers.request(
            ctx(42),
            6133,
            { roomId: table.roomId, bankerType, amount: 20000, maxWinLoseAmount: 10000 },
            (game.config as typeof game.config & { bankerAreas: readonly (readonly number[])[] })
              .bankerAreas,
          ),
        );
      await run(() =>
        bankers.boundary(
          ctx(42),
          (game.config as typeof game.config & { bankerAreas: readonly (readonly number[])[] })
            .bankerAreas,
        ),
      );
      assert.equal(sessions.get(42).wallet, 1000000);
      assert.equal(authority.account(42).carry.amount, 40000);
      assert.equal(wallet.available(sessions.get(42)), 960000);
      // The account owns one carry even when it banks both areas. Room ticks
      // must renew it before Redis can expire it between hands.
      authority.account(42).ttlMs = 59000;
      const originalCarry = structuredClone(authority.account(42).carry);
      const collateralMember = table.hundredBankers.entries[0].collateralMember;
      assert.ok(collateralMember);
      await run(() => wallet.guardCashTable(table));
      const renewed = authority.cashCalls.at(-1);
      assert.deepEqual(renewed.steps.map((step) => step.kind), ["renew"]);
      assert.equal(authority.account(42).ttlMs, 300000);
      assert.deepEqual(authority.account(42).carry, originalCarry);
      assert.equal(sessions.get(42).wallet, 1000000);
      table.state = 2;
      table.phaseEndsAt = Date.now() + 60000;
      // Both regions stay active and must reject wagers after requesting
      // down-bank during the hand, until settlement releases the collateral.
      for (const bankerType of [1, 2])
        await run(() =>
          bankers.request(
            ctx(42),
            6134,
            { roomId: table.roomId, bankerType },
            (game.config as typeof game.config & { bankerAreas: readonly (readonly number[])[] })
              .bankerAreas,
          ),
        );
      const areas = game.betOptions(table).areas,
        area = areas.find((a) => a.areaId === 1),
        amount = game.betOptions(table).minBet;
      const request = {
        roomId: table.roomId,
        roomType: type,
        params: [{ areaId: area.areaId, total: amount }],
        customData: 3,
      };
      await run(() => game.onMessage(ctx(42), SEND.BET, request));
      assert.equal(
        messages.findLast((m) => m.id === PUSH.BET_RESPONSE).payload.errorMsg,
        bankers.BANKER_BET_ERROR,
      );
      assert.equal(await run(() => game.placeBet(ctx(42), request, PUSH.MB_ROOM_BET_RES)), false);
      assert.deepEqual(messages.findLast((m) => m.id === PUSH.MB_ROOM_BET_RES).payload, {
        roomType: type,
        roomId: table.roomId,
        code: 1,
        points: 1000000,
        customData: 3,
        myBets: [],
        errorMsg: bankers.BANKER_BET_ERROR,
      });
      assert.ok(!table.playerBets.has(42));
      assert.ok(table.totalBetsByArea.every((row) => row.total === 0));
      assert.equal(authority.account(42).balance, 1000000);
      assert.equal(authority.calls.filter((c) => c.method === "bet").length, 0);
      await run(() =>
        game.placeBet(hundredWalletContext(ctx(43), sessions.get(43)), {
          roomId: table.roomId,
          roomType: type,
          params: [{ areaId: area.areaId, total: amount }],
        }),
      );
      assert.equal(sessions.get(43).wallet, 1000000 - amount);
      await run(() => game.engine.applyCycle(io, table, 3));
      assert.ok(
        authority.calls
          .filter((c) => c.method === "bet")
          .some((c) =>
            c.request.items.some(
              (item) =>
                item.userId === 42 && item.amount === "0.00" && item.areaId === "banker:20000",
            ),
          ),
      );
      await run(() => game.engine.applyCycle(io, table, 4));
      assert.equal(
        authority.calls.filter((c) => c.method === "prePay").at(-1).request.items.length,
        robotBettor ? 1 : 2,
      );
      await run(() => game.engine.applyCycle(io, table, 6));
      const settled = authority.calls.filter((c) => c.method === "settlement");
      assert.equal(settled.length, 1);
      assert.equal(settled[0].request.mode, "BANKER_NET");
      assert.deepEqual(settled[0].request.items.map((item) => item.userId), robotBettor ? [42] : [42, 43]);
      const bankerItem = settled[0].request.items.find((item) => item.userId === 42),
        net = bankerItem.netScore.startsWith("-")
          ? -moneyToScore(bankerItem.netScore.slice(1))
          : moneyToScore(bankerItem.netScore);
      assert.equal(authority.account(42).balance, 1000000 + net);
      assert.equal(authority.account(42).carry.amount, 40000 + net);
      assert.equal(
        table.hundredBankers.entries.reduce((n, e) => n + e.amount, 0),
        authority.account(42).carry.amount,
      );
      await run(() => game.engine.applyCycle(io, table, 6));
      assert.equal(authority.calls.filter((c) => c.method === "settlement").length, 1);
      const before = sessions.get(42).wallet;
      await run(() => game.engine.applyCycle(io, table, 8));
      await run(() =>
        bankers.boundary(
          ctx(42),
          (game.config as typeof game.config & { bankerAreas: readonly (readonly number[])[] })
            .bankerAreas,
        ),
      );
      assert.equal(authority.account(42).carry, null);
      assert.equal(sessions.get(42).wallet, before);
      assert.equal(table.hundredBankers.entries.length, 0);
      assert.equal(bankers.isBanker(table, 42), false);
      assert.equal(table.hundredBankers.collaterals.size, 0);
      await assert.rejects(
        run(() => wallet.registerBanker(table, {}, sessions.get(42), collateralMember, 10000)),
        { code: "CARRY_CONFLICT", message: "Banker collateral is not funded" },
      );
      assert.equal(authority.account(42).carry, null);
      assert.ok(
        authority.cashCalls.every((c) =>
          c.steps.every((step) => ["reserve", "release", "renew"].includes(step.kind)),
        ),
      );
    },
  );
