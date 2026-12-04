import type { RoomConfig } from "../../../shared/types.ts";
import type { GameContext } from "./game-types.ts";
import type { RoomState, PlayerSession } from "../../../shared/types.ts";
import type { SlotsSettings, SlotsTable } from "./slots-types.ts";
import { SEND, PUSH } from "../messages.ts";
import { GameBase } from "./GameBase.ts";

export class SlotsGame<TTable extends SlotsTable = SlotsTable> extends GameBase<TTable> {
  declare config: SlotsSettings;
  createTable(roomId: number, roomType: number, roomRow: RoomConfig): SlotsTable {
    return {
      ...super.createTable(roomId, roomType, roomRow),
      gameRoomId: Number(roomId) + 1000000,
      history: [] as unknown[],
      roomIndex: Number(roomRow?.room_index || this.config.defaultRoomIndex || 0),
    } as SlotsTable;
  }

  playerState(rawTable: RoomState, session: PlayerSession, ..._extra: unknown[]) {
    const table = rawTable as unknown as SlotsTable;
    return {
      code: 0,
      roomId: table.roomId,
      gameRoomId: table.gameRoomId,
      roomTypeCode: table.roomType,
      walletAmount: session.wallet,
    };
  }

  buy(_ctx: GameContext, _payload: unknown): unknown {
    return null;
  }

  historyPayload(rawTable: RoomState, ..._extra: unknown[]) {
    const table = rawTable as unknown as SlotsTable;
    return {
      gameRoomId: table.gameRoomId,
      winInfo: table.history || [],
    };
  }

  async onMessage(ctx: GameContext, msgid: number, payload: unknown) {
    if (msgid === SEND.GGL_STATE) {
      ctx.send(PUSH.GGL_STATE, await this.playerState(ctx.table, ctx.session, ctx));
      return true;
    }
    if (msgid === SEND.GGL_BUY) {
      const result = await this.buy(ctx, payload || {});
      if (result) {
        ctx.send(PUSH.GGL_RESULT, result);
      }
      return true;
    }
    if ([SEND.REQUEST_100_RECORD, SEND.RETURN_100_RECORD].includes(msgid)) {
      ctx.send(PUSH.RETURN_100_RECORD, await this.historyPayload(ctx.table, ctx.session, ctx));
      return true;
    }
    return false;
  }
}
