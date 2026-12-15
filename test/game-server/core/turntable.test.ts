import { fixtureGameContext } from "../../fixtures/game-context";
import type { PlayerSession, GameRuntime } from "../../../shared/types";
import type { TurntableHand } from "../../../game-server/src/core/hundred/turntable/types";
import test from "node:test";
import assert from "node:assert/strict";
import { loadGames } from "../../../game-server/src/games/catalog";
import { seedRooms } from "../../../cache/rpc/seed";
import { AREA_IDS, winningAreas, roomRules, betNet } from "../../../game-server/src/core/hundred/turntable/rules";
import bcbm from "../../../game-server/src/games/arcade-bcbm/config";
import slwh from "../../../game-server/src/games/arcade-slwh/config";
import { TurntableGame } from "../../../game-server/src/core/hundred/turntable/TurntableGame";
const games = await loadGames();
function fixture(type = 53, rng = () => 0) {
  const game = games.byRoomType.get(type),
    row = seedRooms().find((r) => r.room_type === type);
  assert.ok(game?.kind === "hundred");
  const table = game.createTable(row.game_room_config_id * 10000, type, row);
  const session: PlayerSession = { userId: 9, wallet: 1000000 },
    messages = [];
  game.enter(table, session);
  const io = {
    broadcast: (id, data) => messages.push({ id, data: structuredClone(data) }),
    sendUser: (uid, id, data) => messages.push({ uid, id, data: structuredClone(data) }),
    forEachPlayer: (fn) => fn(session),
  };
  const runtime: GameRuntime = {
    wallet: {
      debit(s, n) {
        if (n > s.wallet) return { ok: false };
        s.wallet -= n;
        return { ok: true };
      },
      credit(s, n) {
        s.wallet += n;
        return { ok: true };
      },
    },
  };
  const ctx = { table, session, io, runtime, send: (id, data) => io.sendUser(9, id, data) };
  assert.ok(game.engine.beginRound);
  game.engine.beginRound(io, table, Date.now(), rng);
  return { game, engine: game.engine, table, session, messages, ctx };
}
test("independent wheel draws determine the winning symbol and colour", () => {
  let spin = 0;
  const { table } = fixture(53, () => (spin++ === 0 ? 0.25 : 0.875));
  const hand = table.hand as typeof table.hand & TurntableHand;
  assert.deepEqual([hand.outerIndex, hand.innerIndex], [6, 21]);
  assert.deepEqual(hand.winningAreas.slice(0, 2), [10, 15]);
});
test("all wheel outcomes have exactly two normal wins and complementary reverse bets", () => {
  for (let outer = 1; outer <= 4; outer++)
    for (let inner = 1; inner <= 3; inner++) {
      const wins = winningAreas(outer, inner);
      assert.equal(wins.length, 15);
      assert.deepEqual(wins.slice(0, 2), [(inner - 1) * 4 + outer, 12 + inner]);
      for (let id = 1; id <= 15; id++) assert.notEqual(wins.includes(id), wins.includes(id + 15));
      assert.equal(new Set<any>(wins).size, 15);
    }
  assert.throws(() => winningAreas(0, 1));
});
test("decimal odds settle integer points accurately", () => {
  assert.equal(betNet({ winningAreas: [19] }, { areaId: 19, total: 100 }, { 19: 0.29 }), 29);
  assert.equal(betNet({ winningAreas: [24] }, { areaId: 24, total: 1000 }, { 24: 0.003 }), 3);
  assert.equal(betNet({ winningAreas: [] }, { areaId: 24, total: 1000 }, { 24: 0.003 }), -1000);
});
for (const [type, key, firstOuter, firstInner, areaNineOdds, reverseColourOdds] of [
  [53, "bcbm", 1, 1, 35, 0.5],
  [54, "slwh", 3, 3, 143, 0.04],
  [55, "fqzs", 1, 3, 11, 0.5],
  [56, "mjzl", 1, 3, 287, 0.09],
  [57, "qwby", 1, 3, 287, 0.09],
] as const) {
  test(
    "arcade " +
      type +
      " identity, tracks, 30 odds, result/history, frozen prices and idempotent payout",
    async () => {
      const { game, engine, table, session, messages, ctx } = fixture(type),
        rules = table.rules;
      assert.equal(game.kind, "hundred");
      assert.equal(table.state, 2);
      assert.equal(game.config.name, rules.gameName);
      assert.equal(rules.defaultOuter.length, 24);
      assert.equal(rules.defaultInner.length, 24);
      assert.equal(rules.key, key);
      assert.equal(rules.defaultOuter[0], firstOuter);
      assert.equal(rules.defaultInner[0], firstInner);
      assert.equal(rules.betAreaOdds[9], areaNineOdds);
      assert.equal(rules.betAreaOdds[30], reverseColourOdds);
      const conf = game.buildConf(table);
      assert.equal(
        (conf[rules.key + "Params"] as { gameRoomConfigId: number }).gameRoomConfigId,
        type + 50,
      );
      const snapshot = game.enterSnapshot(table, session);
      assert.equal(Object.keys(snapshot.areaOdds).length, 30);
      assert.equal(snapshot.winningAreas, undefined, "future result is hidden during betting");
      for (const id of AREA_IDS)
        assert.equal(typeof snapshot.hundredParams.betAreaOdds[id].odds, "number");
      const bets = AREA_IDS.map((areaId) => ({ areaId, total: 1000 }));
      assert.equal(game.placeBet(fixtureGameContext(ctx), { roomType: type, params: bets }), true);
      const hand = table.hand as typeof table.hand & TurntableHand;
      const expected = 1000000 + bets.reduce((n, bet) => n + betNet(hand, bet, hand.areaOdds), 0);
      rules.betAreaOdds = { ...rules.betAreaOdds, 1: 999 };
      await engine.settleRound(ctx);
      await engine.settleRound(ctx);
      assert.equal(session.wallet, expected);
      assert.equal(table.state, 6);
      assert.ok(
        table.phaseEndsAt - Date.now() > 14000,
        "allow original wheel stop and payout animation",
      );
      const result = messages.findLast((m) => m.id === 6208).data;
      assert.equal(result.outerValue, rules.defaultOuter[result.outerIndex]);
      assert.equal(result.innerValue, rules.defaultInner[result.innerIndex]);
      assert.deepEqual(
        [...result.winningAreas, ...result.lostAreas].sort((a, b) => a - b),
        AREA_IDS,
      );
      assert.equal(result.points, expected);
      assert.equal(Object.keys(result.areaWinningScores).length, 30);
      assert.ok(game instanceof TurntableGame);
      const detail = game.engine.historyDetail(table, 9, 1);
      assert.equal(detail.innerValue, result.innerValue);
      assert.equal(detail.outerValue, result.outerValue);
      assert.equal(Object.keys(detail.areaOdds).length, 30);
      assert.equal(Object.keys(detail.betDetailTableMap).length, 30);
      assert.equal(game.engine.historyDetail(table, 10, 1), null);
      assert.deepEqual(table.ways[1].ways, [firstInner]);
      assert.deepEqual(table.ways[2].ways, [{ innerValue: firstInner, outerValue: firstOuter }]);
      const road = [hand.winningAreas[0]];
      assert.deepEqual(result.ways[2].ways, road);
      const catalog = await loadGames();
      const restoredGame = catalog.byRoomType.get(type);
      assert.ok(restoredGame?.kind === "hundred");
      const settledSnapshot = restoredGame.enterSnapshot(table, session);
      assert.equal(settledSnapshot.points, expected);
      assert.equal(settledSnapshot.inning, 1);
      assert.deepEqual(settledSnapshot.ways[2].ways, road);
      engine.tick(ctx.io, table, table.phaseEndsAt + 1, ctx);
      assert.equal(table.state, 10);
      assert.deepEqual(messages.findLast((m) => m.id === 6204).data.ways[2].ways, road);
      engine.tick(ctx.io, table, table.phaseEndsAt + 1, ctx);
      engine.tick(ctx.io, table, table.phaseEndsAt + 1, ctx);
      engine.tick(ctx.io, table, Date.now(), ctx);
      assert.equal(table.inning, 2);
      assert.equal(table.state, 2);
      assert.equal(table.playerBets.size, 0);
      assert.equal(session.wallet, expected);
    },
  );
}
test("malformed bets, expired countdown, wrong room and reverse minimum do not debit", () => {
  const { game, table, session, ctx } = fixture(56);
  for (const total of [NaN, Infinity, -1, 0, 0.5])
    assert.equal(
      game.placeBet(fixtureGameContext(ctx), { roomType: 56, params: [{ areaId: 1, total }] }),
      false,
    );
  assert.equal(
    game.placeBet(fixtureGameContext(ctx), {
      roomType: 56,
      roomId: 1,
      params: [{ areaId: 1, total: 100 }],
    }),
    false,
  );
  assert.equal(
    game.placeBet(fixtureGameContext(ctx), { roomType: 56, params: [{ areaId: 24, total: 100 }] }),
    false,
  );
  table.phaseEndsAt = Date.now() - 1;
  assert.equal(
    game.placeBet(fixtureGameContext(ctx), { roomType: 56, params: [{ areaId: 1, total: 100 }] }),
    false,
  );
  assert.equal(session.wallet, 1000000);
});
test("cancel refunds only owned selected areas once and blocks payout until asynchronous refund completes", async () => {
  const f = fixture();
  assert.equal(
    f.game.placeBet(fixtureGameContext(f.ctx), {
      roomType: 53,
      params: [
        { areaId: 1, total: 100 },
        { areaId: 2, total: 200 },
      ],
    }),
    true,
  );
  let complete;
  f.ctx.runtime.wallet.credit = (s, n) =>
    new Promise<any>((resolve: (value?: any) => void) => {
      complete = () => {
        s.wallet += n;
        resolve({ ok: true });
      };
    });
  const task = f.game.onMessage(fixtureGameContext(f.ctx), 6111, { roomType: 53, areaIds: [1, 1] });
  await Promise.resolve();
  assert.equal(
    f.game.placeBet(fixtureGameContext(f.ctx), {
      roomType: 53,
      params: [{ areaId: 1, total: 100 }],
    }),
    false,
  );
  assert.equal(await f.engine.settleRound(f.ctx), false);
  complete();
  await task;
  assert.equal(f.session.wallet, 999800);
  assert.deepEqual(f.table.playerBets.get(9), [{ areaId: 2, total: 200 }]);
  assert.equal(f.table.totalBetsByArea[1], 0);
  await f.game.onMessage(fixtureGameContext(f.ctx), 6111, { roomType: 53, areaIds: [1] });
  assert.equal(f.session.wallet, 999800);
});
test("failed payout retries remaining wallets without paying completed wallets twice", async () => {
  const f = fixture();
  f.game.placeBet(fixtureGameContext(f.ctx), { roomType: 53, params: [{ areaId: 1, total: 100 }] });
  let attempts = 0;
  f.ctx.runtime.wallet.credit = (s, n) => {
    if (++attempts === 1) return { ok: false };
    s.wallet += n;
    return { ok: true };
  };
  await assert.rejects(async () => f.engine.settleRound(f.ctx), /credit rejected/);
  assert.equal(f.table.hand.settled, undefined);
  assert.equal(f.session.wallet, 999900);
  await f.engine.settleRound(f.ctx);
  await f.engine.settleRound(f.ctx);
  assert.equal(f.session.wallet, 1003500);
  assert.equal(attempts, 2);
});

test("uncertain cancellation keeps the same refund key and retries after the betting deadline", async () => {
  const f = fixture();
  f.game.placeBet(fixtureGameContext(f.ctx), { roomType: 53, params: [{ areaId: 1, total: 100 }] });
  const receipts = new Map(),
    keys = [];
  f.ctx.runtime.wallet.credit = (session, amount, meta) => {
    keys.push(meta.key);
    if (receipts.has(meta.key)) return receipts.get(meta.key);
    session.wallet += amount;
    receipts.set(meta.key, { ok: true });
    throw new Error("refund acknowledgment lost");
  };
  await assert.rejects(
    Promise.resolve(
      f.game.onMessage(fixtureGameContext(f.ctx), 6111, { roomType: 53, areaIds: [1] }),
    ),
    /acknowledgment lost/,
  );
  assert.equal(
    f.table.playerBets.get(9)[0].total,
    100,
    "retain the unresolved bet until refund is confirmed",
  );
  assert.equal(
    f.game.placeBet(fixtureGameContext(f.ctx), {
      roomType: 53,
      params: [{ areaId: 1, total: 100 }],
    }),
    false,
  );
  assert.equal(await f.engine.settleRound(f.ctx), false);
  f.table.phaseEndsAt = Date.now() - 1;
  await f.engine.tick(f.ctx.io, f.table, Date.now(), f.ctx);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.equal(receipts.size, 1);
  assert.equal(f.session.wallet, 1000000);
  assert.deepEqual(f.table.playerBets.get(9), []);
  assert.equal(f.table.hand.pendingCancel, undefined);
});
test("configuration rejects invalid tracks and odds instead of emitting NaN", () => {
  for (const value of [NaN, Infinity, -1, 0.0001])
    assert.throws(
      () => roomRules({ room_type: 53, payload: { betAreaOdds: { 1: value } } }, bcbm),
      /odds/,
    );
  assert.throws(() => roomRules({ room_type: 54, payload: { defaultInner: [1] } }, slwh), /track/);
  for (const type of [53, 54, 55, 56, 57])
    for (const r of [0, 0.1, 0.5, 0.999999]) {
      const { table } = fixture(type, () => r),
        hand = table.hand as typeof table.hand & TurntableHand;
      assert.ok(hand.outerIndex >= 0 && hand.outerIndex < 24);
      assert.ok(hand.innerIndex >= 0 && hand.innerIndex < 24);
    }
});
