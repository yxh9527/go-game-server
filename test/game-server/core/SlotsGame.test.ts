import { fixtureGameContext } from "../../fixtures/game-context.ts";
import type { PlayerSession } from "../../../shared/types.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { SlotsGame } from "../../../game-server/src/core/SlotsGame.ts";
import { SEND, PUSH } from "../../../game-server/src/messages.ts";

class DemoSlots extends SlotsGame {
  constructor() {
    super({ id: "demo-s", kind: "slots", roomTypes: [61], confRoomType: "x", defaultRoomIndex: 1 });
  }

  buy(ctx, payload) {
    const face = Number(payload.faceValue || 100);
    ctx.session.wallet -= face;
    return { code: 0, winAmount: 0, walletAmount: ctx.session.wallet };
  }
}

test("SlotsGame buy and state go through base onMessage", async () => {
  const game = new DemoSlots();
  const table = game.createTable(61, 61, {});
  const session: PlayerSession = { userId: 1, wallet: 500 };
  const sent = [];
  const ctx = {
    table,
    session,
    send(id, payload) {
      sent.push({ id, payload });
    },
  };
  await game.onMessage(fixtureGameContext(ctx), SEND.GGL_STATE, {});
  await game.onMessage(fixtureGameContext(ctx), SEND.GGL_BUY, { faceValue: 100 });
  assert.equal(session.wallet, 400);
  assert.ok(sent.some((m) => m.id === PUSH.GGL_STATE));
  assert.ok(sent.some((m) => m.id === PUSH.GGL_RESULT && m.payload.walletAmount === 400));
});
