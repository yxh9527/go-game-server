import test from "node:test";
import assert from "node:assert/strict";
import type { RoomState } from "../../../../shared/types.ts";
import type { GameContext } from "../../../../game-server/src/core/game-types.ts";
import type { SlotsTable } from "../../../../game-server/src/core/slots-types.ts";
import type {
  ScratchEngineContext,
  ScratchEngineOptions,
  ScratchEngineSession,
  ScratchRequest,
  ScratchTicketService,
} from "../../../../game-server/src/games/ggl-core/engine-types.ts";
import * as engine from "../../../../game-server/src/games/ggl-core/engine.ts";
import { GglMjhlGame } from "../../../../game-server/src/games/ggl-mjhl/GglMjhlGame.ts";
import { GglQueenGame } from "../../../../game-server/src/games/ggl-queen/GglQueenGame.ts";

test("actual scratch engine exports require concrete ticket tables and services while keeping client requests unknown", () => {
  const verify = (
    legacy: RoomState,
    slots: SlotsTable,
    host: GameContext,
    ctx: ScratchEngineContext,
    session: ScratchEngineSession,
    options: ScratchEngineOptions,
    request: ScratchRequest,
  ) => {
    engine.scratchConf(ctx.table);
    engine.multiRoomSnapshot(ctx.table);
    engine.scratchRequest(ctx, "state", null);
    engine.buyTicket(ctx.table, session, ["unvalidated"], options);
    // @ts-expect-error A registry view does not prove scratch denomination and ticket configuration.
    engine.scratchConf(legacy);
    // @ts-expect-error Ordinary slots do not supply a scratch reel profile or supported denominations.
    engine.multiRoomSnapshot(slots);
    // @ts-expect-error A dispatcher context has not selected a concrete scratch table/service yet.
    engine.scratchRequest(host, "reveal", {});
    // @ts-expect-error Multi-bet also keeps the concrete service boundary.
    engine.multiBet(host, {});
    // @ts-expect-error Direct legacy state and purchase wrappers require the concrete table.
    engine.scratchState(legacy, session);
    // @ts-expect-error Native history uses the selected scratch table and ticket service.
    engine.scratchHistory(host);
    // @ts-expect-error Options cannot replace a table or player selected by the wrapper.
    options.table = ctx.table;
    // @ts-expect-error An unparsed denomination is unknown until the original validation runs.
    const value: number = request.faceValue;
    // @ts-expect-error Service results keep numeric business error codes.
    ctx.runtime!.scratchTickets!.state = async () => ({ code: "0" });
    void value;
  };
  void verify;
});

test("direct scratch wrappers retain the selected table, session, service and original reveal body for both games", async () => {
  for (const Game of [GglMjhlGame, GglQueenGame]) {
    const table = new Game().createTable(700000, Game === GglMjhlGame ? 61 : 63, {}),
      session = { userId: 42, agentId: 7, wallet: 1000, inRoom: true };
    const historyRows = [{ serialNo: "paid" }],
      calls: { method: string; ctx: ScratchEngineContext; body?: ScratchRequest }[] = [];
    const tickets: ScratchTicketService = {
      authoritative: true,
      async state(ctx, body) {
        calls.push({ method: "state", ctx, body });
        return { code: 0, pendingTickets: [] };
      },
      async reveal(ctx, body) {
        calls.push({ method: "reveal", ctx, body });
        return {
          code: 0,
          serialFull: "paid",
          faceValue: 100,
          winAmount: 200,
          finalReportStored: true,
        };
      },
      async search() {
        throw Error("unexpected search");
      },
      async purchase() {
        throw Error("unexpected purchase");
      },
      async history(ctx) {
        calls.push({ method: "history", ctx });
        return historyRows;
      },
    };
    const runtime = { env: "prod", scratchTickets: tickets },
      io = {},
      options: ScratchEngineOptions = { runtime, io };
    let reports = 0;
    table.recordUserCenter = () => {
      reports++;
    };
    const state = await engine.scratchState(table, session, options);
    const body = { serialFull: "paid", revealMode: "SPECIFIED" };
    const revealed = await engine.buyTicket(table, session, body, options);
    const history = await engine.scratchHistory({ table, session, runtime });
    assert.equal(state.roomId, table.roomId);
    assert.equal(state.gameRoomId, table.gameRoomId);
    assert.equal(revealed.code, 0);
    assert.equal(revealed.serialFull, "paid");
    assert.equal(history.winInfo, historyRows);
    assert.equal(reports, 0);
    assert.deepEqual(
      calls.map((call) => call.method),
      ["state", "reveal", "history"],
    );
    assert.equal(calls[1].body, body);
    for (const call of calls) {
      assert.equal(call.ctx.table, table);
      assert.equal(call.ctx.session, session);
      assert.equal(call.ctx.runtime, runtime);
    }
    assert.equal(calls[0].ctx.io, io);
    assert.equal(calls[1].ctx.io, io);
    assert.equal(session.wallet, 1000);
  }
});
