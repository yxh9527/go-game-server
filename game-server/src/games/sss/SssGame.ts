import type { RoomConfig } from "../../../../shared/types.ts";
import type {
  SssTable,
  SssMember,
  SssGameContext,
  SssTableContext,
  SssCreatedTable,
  SssRoomInfo,
} from "./types.ts";
import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { SeatGame } = await rel<typeof import("../../core/SeatGame.ts")>(
  import.meta.url,
  "../../core/SeatGame.ts",
  v,
);
const { default: config, roomRules } = await rel<typeof import("./config.ts")>(
  import.meta.url,
  "./config.ts",
  v,
);
const { SEND, PUSH } = await rel<typeof import("./messages.ts")>(
  import.meta.url,
  "./messages.ts",
  v,
);
const engine = await rel<typeof import("./engine.ts")>(import.meta.url, "./engine.ts", v);
const { queryNativeHistory } = await rel<typeof import("../../core/game-history.ts")>(
  import.meta.url,
  "../../core/game-history.ts",
  v,
);

export class SssGame extends SeatGame<SssTable> {
  declare config: typeof config;
  // The shared factory and room projection apply this game's extra fields.
  declare createTable: (roomId: number, roomType: number, roomRow: RoomConfig) => SssCreatedTable;
  declare roomInfo: (table: SssTable) => SssRoomInfo;
  constructor() {
    super(config);
  }
  extraTableFields(row: RoomConfig) {
    const rules = roomRules(row);
    return {
      roomRules: rules,
      ante: rules.ante,
      carryMin: rules.carryMin,
      playMode: rules.playMode,
      history: [],
    };
  }
  roomPolicy(table: SssTable) {
    return roomRules(table.cfg);
  }
  params(table: SssTable) {
    const r = table.hand?.rules || table.roomRules;
    return { ...r, playerCount: r.maxPeople };
  }
  buildConf(table: SssTable) {
    const maxPeople: number = this.maxPeople(table);
    return {
      roomType: "sss",
      sssParams: this.params(table),
      playMode: table.playMode,
      gameRoomConfigId: Number(table.cfg!.game_room_config_id),
      maxPeople,
      disusePoint: table.roomRules.disusePoint,
      allowCarryOut: true,
      hundredSwitch: false,
    };
  }
  extraRoomInfo(table: SssTable) {
    return {
      sss: this.params(table),
      playMode: table.playMode,
      gameState: engine.gameState(table),
      disusePoint: table.roomRules.disusePoint,
      allowCarryOut: true,
      chatHistory: [],
      roomClassification: Number(table.cfg!.room_classification) || 2,
    };
  }
  holdSeatUntilRoundEnd(table: SssTable, member: Pick<SssMember, "uid">): boolean {
    return table.hand?.players.some((p) => p.uid === member.uid) || false;
  }
  onJoin(ctx: SssGameContext): void {
    super.onJoin(ctx);
    ctx.send(2206, this.roomInfo(ctx.table));
  }
  onPlayingSnapshot(ctx: SssGameContext): void {
    engine.pushSnapshot(ctx.send, ctx.table, ctx.session);
  }
  onMessage(
    ctx: SssGameContext,
    id: number,
    body: Record<string, unknown> = {},
  ): boolean | Promise<boolean> {
    if (super.onMessage(ctx, id, body)) return true;
    if (id === SEND.ARRANGE) return engine.arrange(ctx.io, ctx.table, ctx.session.userId, body);
    if (id === SEND.START) {
      this.queueStart(ctx.table);
      return true;
    }
    if (id === SEND.HISTORY) {
      if (ctx.runtime?.env === "prod")
        return queryNativeHistory(ctx, body).then((data: unknown) => {
          ctx.send(PUSH.HISTORY, data);
          return true;
        });
      ctx.send(PUSH.HISTORY, engine.historyPayload(ctx.table, body, ctx.session.userId));
      return true;
    }
    if (id === SEND.ADD_TIME) {
      return engine.addTime(ctx.io, ctx.table, ctx.session.userId);
    }
    return false;
  }
  startRound(ctx: SssTableContext): void {
    return engine.begin(ctx.io, ctx.table);
  }
  playTick(ctx: SssTableContext, now: number): void {
    return engine.tick(ctx.io, ctx.table, now);
  }
}
export default new SssGame();
