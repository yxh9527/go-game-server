import type {
  GameDefinition,
  GameTable,
  RoomConfig,
  Score,
} from "../../../shared/types";
import { PUSH } from "../messages";
import type { GameContext, TableContext, GameTask, GameTableSeed } from "./game-types";
import type { WireValue } from "../../../shared/wire-value";

export class GameBase<TTable extends object = GameTable, TConfig extends GameDefinition = GameDefinition> {
  declare config: TConfig;

  constructor(config: TConfig) {
    this.config = config;
  }

  get id(): string {
    return this.config.id;
  }

  get kind(): TConfig["kind"] {
    return this.config.kind;
  }

  get roomTypes(): number[] {
    return this.config.roomTypes;
  }

  createTable(roomId: number, roomType: number, roomRow?: RoomConfig): GameTableSeed {
    return {
      gameId: this.id,
      kind: this.kind,
      roomId: Number(roomId),
      roomType: Number(roomType) || this.roomTypes[0],
      cfg: roomRow || {},
      config: this.config,
    };
  }

  buildConf(table: TTable): { roomType: string | number | undefined; playMode: number } {
    return {
      roomType: this.config.confRoomType,
      playMode: Number((table as { cfg?: { play_mode?: unknown } }).cfg?.play_mode || 0),
    };
  }

  onJoin(ctx: GameContext<TTable>): void {
    ctx.send(PUSH.ROOM_TYPE_RESULT, {
      roomId: (ctx.table as { roomId?: number }).roomId,
      roomType: (ctx.table as { roomType?: number }).roomType,
      clubId: ctx.session.clubId || 0,
      playerClubId: ctx.session.clubId || 0,
      exchangeRate: 1,
      conf: this.buildConf(ctx.table),
    });
  }

  onLoginRoom(_ctx: GameContext<TTable>): void {}

  onMessage(
    _ctx: GameContext<TTable>,
    _msgid: number,
    _payload: WireValue,
  ): boolean | void | Promise<boolean | void> {}

  tick(_ctx: TableContext<TTable>): GameTask {}

  onLeave(_ctx: GameContext<TTable>): Score {
    return 0;
  }
}
