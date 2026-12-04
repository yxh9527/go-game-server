import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ZjhGameContext } from "../../../../game-server/src/games/zjh/types.ts";
import { createWallet } from "../../../../game-server/src/wallet/index.ts";
import { SEND } from "../../../../game-server/src/messages.ts";
import { ZJH_OP, ZJH_SEND } from "../../../../game-server/src/games/zjh/messages.ts";
import { historyFixture } from "../../../fixtures/hot-history.mts";

test("typed zjh inheritance keeps the original comparison hand, seats and carry owners across replacement", async (t) => {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const runtime = historyFixture(
    ["games/zjh/ZjhGame.ts", "core/SeatGame.ts", "core/GameBase.ts"].map((file) =>
      fileURLToPath(new URL("../../../../game-server/src/" + file, import.meta.url)),
    ),
  );
  const wallet = createWallet({ mode: "local", local_balance: 0 });
  try {
    runtime.write(0);
    const old = (await runtime.load(
      "zjh/ZjhGame.ts",
      0,
    )) as typeof import("../../../../game-server/src/games/zjh/ZjhGame.ts");
    const game = new old.ZjhGame(),
      table = game.createTable(700000, 25, { ante: 10, carry_min: 100 });
    const sessions = [
      { userId: 42, agentId: 7, name: "a", wallet: 10000 },
      { userId: 43, agentId: 7, name: "b", wallet: 10000 },
    ];
    const contexts = sessions.map((session) => {
      const ctx: ZjhGameContext & { wallet: typeof wallet } = {
        table,
        session,
        wallet,
        send() {},
        io: {
          broadcast() {},
          send() {},
          sendUser() {},
          forEachPlayer(visit) {
            sessions.forEach(visit);
          },
        },
      };
      game.onJoin(ctx);
      game.onMessage(ctx, SEND.SEND_SITDOWN, {});
      game.onMessage(ctx, SEND.SEND_CARRY_SCORE, { carryIn: 5 });
      return ctx;
    });
    game.startRound(contexts[0]);
    const hand = table.hand!,
      seats = [...table.members],
      stats = table.roomFeatures;
    const contextFor = (uid: number) => contexts.find((ctx) => ctx.session.userId === uid)!;
    while (hand.round === 1)
      game.onMessage(contextFor(hand.actorUid), ZJH_SEND.ACTION, { operation: ZJH_OP.CALL });
    const actor = hand.actorUid,
      target = table.members.find((member) => member.uid !== actor)!;
    game.onMessage(contextFor(actor), ZJH_SEND.ACTION, { operation: ZJH_OP.LOOK });
    game.onMessage(contextFor(actor), ZJH_SEND.ACTION, {
      operation: ZJH_OP.COMPARE,
      operationData: 0,
      targetUid: target.uid,
    });
    const pause = hand.comparisonPause;
    assert.ok(pause);
    const balances = sessions.map((session) => session.wallet),
      tokens = sessions.map((session) => wallet.carryRecord(session)!.token);
    runtime.write(1);
    const next = (await runtime.load("zjh/ZjhGame.ts", 1)) as typeof old;
    const replacement = new next.ZjhGame();
    const info = replacement.roomInfo(table);
    assert.equal(info.ctjh.ante, 10);
    assert.equal(table.hand, hand);
    assert.equal(hand.comparisonPause, pause);
    assert.equal(table.roomFeatures, stats);
    replacement.onMessage(contextFor(actor), SEND.SEND_STANDUP, {});
    assert.equal(seats.find((member) => member.uid === actor)!.standAfterRound, true);
    assert.equal(table.members.length, 2);
    for (let i = 0; i < sessions.length; i++) {
      assert.equal(table.members[i], seats[i]);
      assert.equal(sessions[i].wallet, balances[i]);
      assert.equal(wallet.carryRecord(sessions[i])!.token, tokens[i]);
    }
    assert.equal(table.hand, hand);
    assert.equal(hand.comparisonPause, pause);
  } finally {
    runtime.close();
  }
});
