import type { GameRuntime, PlayerSession } from "../../../shared/types";
import test from "node:test";
import assert from "node:assert/strict";
import { seatFinanceAuthority, signedFinanceScore } from "../../fixtures/seat-finance-authority";
import { createRegistry } from "../../../game-server/src/registry";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative";
import { createRoundFinance } from "../../../game-server/src/wallet/round-finance";
import { createGameRouteIndex } from "../../../shared/rpc/game-routes";
import { BlackjackGame } from "../../../game-server/src/games/blackjack/BlackjackGame";
import * as engine from "../../../game-server/src/games/blackjack/engine";
import * as bank from "../../../game-server/src/games/blackjack/banker";
import * as casino from "../../../game-server/src/games/blackjack/casino";
import { SEND } from "../../../game-server/src/games/blackjack/messages";
import { makeShoe } from "../../../game-server/src/games/blackjack/hand";
import { installUserCenter } from "../../../game-server/src/core/history/user-center";

for (const withBanker of [false, true])
  test("casino unified wagers and settlement, banker=" + withBanker, async () => {
    const game = new BlackjackGame(),
      table = game.createTable(31010000, 31, {
        game_type: 31,
        room_type: 31,
        play_mode: 1,
        ante: 100,
        carry_min: 0,
        finance_level: 1,
        game_room_config_id: 3101,
        game_number: 92031,
      });
    table.agentId = 7;
    const authority = seatFinanceAuthority(),
      registry = createRegistry(),
      wallet = createAuthoritativeWallet({ common: authority.common }),
      runtime: GameRuntime = {
        env: "prod",
        registry,
        wallet,
        config: { finance: { banker_net_room_types: [31] } } as any,
        log: { error() {} },
      };
    registry.setTable(
      table.roomId,
      table as unknown as import("../../../shared/types").RoomState,
      7,
      game.id,
    );
    wallet.configureLottery(
      createRoundFinance(authority.common, {
        routes: createGameRouteIndex([
          {
            gameType: 31,
            roomType: 31,
            number: table.cfg.game_number,
            symbol: "casino-bj",
            state: 1,
            isFrozen: 0,
          },
        ]),
      }),
      [31],
      runtime,
    );
    assert.equal(wallet.bankerNetEnabledFor(table), true);
    assert.equal(wallet.bankerNetEnabledFor({ ...table, roomType: 58 } as any), false);
    installUserCenter(runtime);
    const sessions = new Map();
    for (const uid of [42, 43, 44]) {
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
    const io = {
        env: "prod",
        wallet,
        broadcast() {},
        send() {},
        sendUser() {},
        forEachPlayer: (fn) => sessions.forEach(fn),
        sessionFor: (uid) => sessions.get(uid),
      },
      run = (fn) => wallet.run(fn, runtime),
      ctx = (uid) => ({ runtime, table, session: sessions.get(uid), io, send() {} });
    const member = { uid: 43, pos: 0, point: 0, name: "player", bot: false, state: 2 };
    table.members.push(member);
    casino.bindWalletSeat(member, sessions.get(43));
    if (withBanker) {
      await run(() =>
        bank.request(ctx(42), 4509, {
          bankerType: 1,
          amount: 20000,
          maxWinLoseAmount: 10000,
          bankerCount: 10,
        }),
      );
      table.phase = "starting";
      table.startAt = 0;
      await run(() => bank.flush(ctx(42)));
      assert.equal(authority.account(42).balance, 1000000);
      assert.equal(authority.account(42).carry.amount, 20000);
    }
    table.observers = [{ uid: 42 }, { uid: 44 }];
    // Dealer has 17. The occupied seat has two identical tens across the shoe.
    await run(() => engine.begin(io, table, Date.now(), [9, 6, 9, 9, ...makeShoe()]));
    assert.ok(table.hand);
    await run(() =>
      engine.act(io, table, 43, SEND.BET, {
        betAmount: 100,
        targetPos: 1,
        pairAmount: 100,
        notPairAmount: 0,
      }),
    );
    assert.equal(authority.account(43).balance, 999800);
    assert.equal(member.point, 0);
    const side = { betAmount: 100, pairAmount: 100, notPairAmount: 100, targetPos: 1 };
    if (withBanker) {
      assert.equal(await run(() => engine.act(io, table, 42, SEND.BET, side)), false);
      assert.equal(authority.account(42).balance, 1000000);
      assert.ok(!table.hand.sideWagers.has(42));
    }
    await run(() =>
      bank.request(ctx(44), 4509, {
        bankerType: 2,
        amount: 20000,
        maxWinLoseAmount: 10000,
        bankerCount: 10,
      }),
    );
    assert.equal(bank.isActive(table, 44), false);
    assert.equal(await run(() => engine.act(io, table, 44, SEND.BET, side)), true);
    assert.equal(authority.account(44).balance, 999700);
    assert.equal(
      table.hand.players.some((p) => p.uid === 44),
      false,
    );
    table.observers = table.observers.filter((o) => o.uid !== 44);
    await run(() => bank.leave(ctx(44)));
    sessions.delete(44);
    for (let i = 0; i < 100 && !table.hand.settled; i++)
      await run(() => engine.tick(io, table, table.hand.deadline));
    assert.equal(table.hand.settled, true);
    const result = table.hand.results.find((r) => r.uid === 43),
      settlement = authority.calls.find((c) => c.method === "settlement");
    assert.ok(settlement);
    assert.equal(settlement.request.mode, withBanker ? "BANKER_NET" : "NORMAL");
    assert.equal(member.point, 0);
    assert.equal(result.gameScore, 100);
    assert.equal(authority.account(43).balance, 1000000 + 2600 - 130);
    assert.equal(authority.account(44).balance, 1002375);
    const observerItems = settlement.request.items.filter((i) => i.userId === 44);
    assert.equal(observerItems.length, 1);
    const observer = JSON.parse(observerItems[0].record);
    assert.deepEqual(observer.sideBetReview.items[0], {
      seatPos: 1,
      anteBet: 100,
      anteProfit: 100,
      pairBet: 100,
      pairProfit: 2500,
      notPairBet: 100,
      notPairProfit: -100,
      seatProfit: 2500,
    });
    assert.equal(observer.completedDisplayReport.effectiveBet, 300);
    assert.equal(observer.tax, 125);
    assert.equal(observerItems[0].pump, withBanker ? "0.00" : "1.25");
    const mainItem = settlement.request.items.find((i) => i.userId === 43);
    assert.equal(JSON.parse(mainItem.record).tax, 130);
    assert.equal(mainItem.pump, withBanker ? "0.00" : "1.30");
    assert.equal(observer.completedDisplayReport.net, 2375);
    assert.equal(observer.completedDisplayReport.detail.nativeHistory, undefined);
    assert.equal(observer.completedDisplayReport.detail.firstGameList, undefined);
    assert.equal(observer.completedDisplayReport.detail.personalPlayer?.uid, 44);
    assert.equal(engine.historyPayload(table, {}, 44).sideBetReviews?.[0]?.totalProfit, 2500);
    assert.ok(
      JSON.parse(settlement.request.items.find((i) => i.userId === 43).record)
        .completedDisplayReport,
    );
    assert.equal(sessions.get(43).wallet, authority.account(43).balance);
    const before = authority.calls.filter((c) => c.method === "settlement").length;
    await run(() => engine.settle(io, table));
    assert.equal(authority.calls.filter((c) => c.method === "settlement").length, before);
    if (withBanker) {
      const item = settlement.request.items.find((i) => i.userId === 42),
        net = signedFinanceScore(item.netScore);
      assert.equal(authority.account(42).carry.amount, 20000 + net);
      await run(() => bank.request(ctx(42), 4510, { bankerType: 1 }));
      await run(() => engine.tick(io, table, table.hand.deadline));
      table.startAt = 0;
      await run(() => bank.flush(ctx(42)));
      assert.equal(authority.account(42).carry, null);
      assert.equal(authority.account(42).balance, 1000000 + net);
    }
  });
