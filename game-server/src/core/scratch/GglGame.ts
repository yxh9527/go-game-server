import type { GameContext } from "../game-types";
import type { RoomState, RoomConfig } from "../../../../shared/types";
import type {
  ScratchSettings,
  ScratchMethod,
  ScratchEngineTable,
  ScratchEngineContext,
  ScratchEngineOptions,
} from "./types";
import type { ScratchTicketRules } from "./ticket-rules";
import { SlotsGame } from "../slots/SlotsGame";
import * as engine from "./engine";
import { SEND, PUSH } from "../../messages";
export class GglGame extends SlotsGame<ScratchEngineTable> {
  declare config: ScratchSettings;
  readonly ticketRules: ScratchTicketRules;
  constructor(config: ScratchSettings, ticketRules: ScratchTicketRules) {
    super(config);
    this.ticketRules = ticketRules;
  }
  createTable(roomId: number, roomType: number, row: RoomConfig) {
    return engine.createScratchTable(roomId, roomType, row, this.config, this.ticketRules);
  }
  buildConf(table: RoomState) {
    return engine.scratchConf(table as unknown as ScratchEngineTable);
  }
  multiRoomSnapshot(table: RoomState) {
    return engine.multiRoomSnapshot(table as unknown as ScratchEngineTable);
  }
  siblingRoomPayload(table: RoomState) {
    return this.multiRoomSnapshot(table);
  }
  multiBet(ctx: GameContext, body: unknown) {
    return engine.multiBet(ctx as unknown as ScratchEngineContext, body);
  }
  beforeLeave(ctx: GameContext) {
    ctx.session.inRoom = false;
    // Queue behind any purchase/reveal already accepted on this connection.
    return engine.scratchState(
      ctx.table as unknown as ScratchEngineTable,
      ctx.session,
      ctx as unknown as ScratchEngineOptions,
    );
  }
  async onMessage(ctx: GameContext, msgid: number, body: unknown = {}) {
    const routes: Partial<Record<number, readonly [ScratchMethod, number]>> = {
      [SEND.GGL_STATE]: ["state", PUSH.GGL_STATE],
      [SEND.GGL_BUY]: ["reveal", PUSH.GGL_RESULT],
      [SEND.GGL_SEARCH]: ["search", PUSH.GGL_SEARCH_RESULT],
      [SEND.GGL_PURCHASE]: ["purchase", PUSH.GGL_PURCHASE_RESULT],
    };
    if (routes[msgid]) {
      const [method, response] = routes[msgid];
      ctx.send(
        response,
        await engine.scratchRequest(ctx as unknown as ScratchEngineContext, method, body),
      );
      return true;
    }
    if ([SEND.REQUEST_100_RECORD, SEND.RETURN_100_RECORD].includes(msgid)) {
      try {
        ctx.send(
          PUSH.RETURN_100_RECORD,
          await engine.scratchHistory(ctx as unknown as ScratchEngineContext),
        );
      } catch (err: unknown) {
        ctx.runtime?.log?.error?.("scratch history failed", (err as { message?: unknown }).message);
        ctx.send(PUSH.RETURN_100_RECORD, {
          gameRoomId: (ctx.table as unknown as ScratchEngineTable).gameRoomId,
          code: 100085,
          winInfo: [],
        });
      }
      return true;
    }
    return false;
  }
}
