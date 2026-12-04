import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../../../fixtures/hot-history.mts";
import type { TableIO } from "../../../../game-server/src/core/game-types.ts";
import type { BairenEngineIO } from "../../../../game-server/src/core/bairen-engine-types.ts";
import type { BairenSession } from "../../../../game-server/src/core/bairen-entry-types.ts";
import { visibleCards, betNet } from "../../../../game-server/src/games/hundred-blackjack/hand.ts";

function fixture() {
  return historyFixture(
    [
      "core/HundredGame",
      "core/BairenGame",
      "core/bairen-engine",
      "games/hundred-blackjack/config",
      "games/hundred-blackjack/hand",
      "games/hundred-blackjack/engine",
      "games/hundred-blackjack/HundredBlackjackGame",
      "games/hundred-blackjack/index",
    ].map((name) =>
      fileURLToPath(new URL("../../../../game-server/src/" + name + ".ts", import.meta.url)),
    ),
  );
}

test("typed hundred blackjack retains the original shoe, supply animation and paid-player ledger through replacement", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(Math, "random", () => 0.42);
  const hot = fixture(),
    first: BairenSession = { userId: 42, wallet: 100000 },
    second: BairenSession = { userId: 43, wallet: 100000 };
  let release!: () => void,
    started!: () => void,
    reject = true;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    began = new Promise<void>((resolve) => {
      started = resolve;
    });
  const paid: number[] = [];
  const io: TableIO & BairenEngineIO = {
    wallet: {
      debit(player: BairenSession, amount: number) {
        player.wallet! -= amount;
        return { ok: true };
      },
      async credit(player: BairenSession, amount: number) {
        paid.push(player.userId);
        if (player === second && reject) {
          started();
          await gate;
          return { ok: false };
        }
        player.wallet! += amount;
        return { ok: true };
      },
      async persist() {},
    },
    broadcast() {},
    send() {},
    sendUser() {},
    forEachPlayer(visit) {
      visit(first);
      visit(second);
    },
  };
  try {
    hot.write(0);
    const { default: game } = (await hot.load(
      7,
      0,
    )) as typeof import("../../../../game-server/src/games/hundred-blackjack/index.ts");
    const { BairenGame } = (await hot.load(
      1,
      0,
    )) as typeof import("../../../../game-server/src/core/BairenGame.ts");
    assert.equal(game.createTable, BairenGame.prototype.createTable);
    const table = game.createTable(700000, 60, {
      play_mode: 0,
      robot_behavior: { enabled: false },
    });
    const ctx = { table, session: first, io, runtime: { env: "dev" as const }, send() {} };
    game.onJoin(ctx);
    game.onJoin({ ...ctx, session: second });
    game.tick(ctx);
    const hand = table.hand!,
      shoe = table.blackjackShoe!;
    assert.ok(hand);
    assert.ok(shoe);
    const visible = visibleCards(hand),
      cards = hand.cards,
      infos = hand.blackJackAreaInfos,
      odds = hand.areaOdds!,
      cursor = shoe.cursor,
      bets = table.playerBets;
    for (const values of Object.values(visible))
      assert.equal(values.filter((card) => card >= 0).length, 1);
    assert.equal(hand.pricingPool, undefined);
    assert.equal(infos.length, 4);
    const animation = structuredClone(infos),
      area = hand.winningAreas[0] || hand.tieAreas[0];
    const expected = betNet(hand, { areaId: area, total: 1000 }, odds);
    assert.ok(expected >= 0);
    table.state = 2;
    table.phaseEndsAt = now + 20000;
    const body = { roomType: 60, params: [{ areaId: area, total: 1000 }] };
    assert.equal(game.placeBet(ctx, body), true);
    assert.equal(game.placeBet({ ...ctx, session: second }, body), true);
    table.state = 5;
    table.phaseEndsAt = now - 1;
    const task = game.tick(ctx);
    assert.ok(task);
    await began;
    const settlements = hand.settlements!,
      receipt = settlements.get(42),
      road = table.ways[2].ways;
    hot.write(1);
    const { default: next } = (await hot.load(
      7,
      1,
    )) as typeof import("../../../../game-server/src/games/hundred-blackjack/index.ts");
    next.config = { ...next.config, betSeconds: 1 };
    table.rules.cutIndex = 8;
    table.rules.betAreaOdds = { 1: 999 };
    assert.equal(next.tick(ctx), task);
    assert.equal(table.blackjackShoe, shoe);
    assert.equal(shoe.cursor, cursor);
    assert.equal(table.hand, hand);
    assert.equal(hand.cards, cards);
    assert.equal(hand.blackJackAreaInfos, infos);
    assert.deepEqual(infos, animation);
    assert.equal(hand.areaOdds, odds);
    assert.deepEqual(visibleCards(hand), visible);
    assert.equal(shoe.cutIndex, 262);
    assert.equal(table.playerBets, bets);
    release();
    await assert.rejects(task, /credit rejected/);
    assert.equal(table.hundredCycleTask, null);
    assert.equal(hand.settling, false);
    assert.equal(hand.settled, undefined);
    reject = false;
    await next.tick(ctx);
    assert.equal(hand.settlements!.get(42), receipt);
    assert.deepEqual(paid, [42, 43, 43]);
    assert.equal(first.wallet, 100000 + expected);
    assert.equal(second.wallet, 100000 + expected);
    assert.equal(table.ways[2].ways, road);
    assert.equal(road.length, 1);
    assert.equal(hand.settled, true);
    assert.equal(table.blackjackShoe, shoe);
    assert.equal(shoe.cursor, cursor);
    assert.equal(table.playerBets, bets);
    assert.equal(await game.engine.settleRound(ctx), false);
    assert.equal(paid.length, 3);
    now = table.phaseEndsAt + 1;
    await next.tick(ctx);
    now = table.phaseEndsAt + 1;
    await next.tick(ctx);
    assert.equal(table.hand, null);
    now++;
    await next.tick(ctx);
    assert.equal(table.blackjackShoe, shoe);
    assert.equal(table.hand!.shoeStart, cursor);
  } finally {
    release();
    hot.close();
  }
});

test("typed hundred blackjack preserves a cut-card shuffle deadline across wrapper replacement", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const hot = fixture(),
    broadcasts: number[] = [];
  const io: TableIO & BairenEngineIO = {
    broadcast(id) {
      broadcasts.push(id);
    },
    send() {},
    sendUser() {},
    forEachPlayer() {},
  };
  try {
    hot.write(0);
    const { default: game } = (await hot.load(
      7,
      0,
    )) as typeof import("../../../../game-server/src/games/hundred-blackjack/index.ts");
    const hand = (await hot.load(
      4,
      0,
    )) as typeof import("../../../../game-server/src/games/hundred-blackjack/hand.ts");
    const table = game.createTable(700000, 60, {
      play_mode: 0,
      robot_behavior: { enabled: false },
    });
    const oldShoe = hand.newShoe(table, () => 0.42);
    oldShoe.cursor = oldShoe.cutIndex;
    const ctx = { table, io, runtime: { env: "dev" as const } };
    game.tick(ctx);
    assert.equal(table.state, 8);
    assert.equal(table.hand, null);
    const shoe = table.blackjackShoe,
      deadline = table.phaseEndsAt,
      events = broadcasts.length;
    assert.notEqual(shoe, oldShoe);
    assert.equal(deadline, now + 3000);
    hot.write(1);
    const { default: next } = (await hot.load(
      7,
      1,
    )) as typeof import("../../../../game-server/src/games/hundred-blackjack/index.ts");
    now += 1000;
    next.tick(ctx);
    assert.equal(table.state, 8);
    assert.equal(table.hand, null);
    assert.equal(table.blackjackShoe, shoe);
    assert.equal(table.phaseEndsAt, deadline);
    assert.equal(broadcasts.length, events);
    now = deadline + 1;
    next.tick(ctx);
    assert.equal(table.state, 1);
    assert.equal(table.blackjackShoe, shoe);
    assert.equal(table.hand!.shoeStart, 0);
  } finally {
    hot.close();
  }
});
