import type { RoomConfig } from "../../../../shared/types.ts";
import type {
  MahjongTable,
  MahjongCreatedTable,
  MahjongGameContext,
  MahjongTableContext,
  MahjongMessage,
  MahjongRoomInfo,
  MahjongMember,
  MahjongConfiguration,
  MahjongRoomExtras,
} from "./entry-types.ts";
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
const { PROTOCOL } = await rel<typeof import("./messages.ts")>(import.meta.url, "./messages.ts", v);
const engine = await rel<typeof import("./engine.ts")>(import.meta.url, "./engine.ts", v);
const { queryNativeHistory } = await rel<typeof import("../../core/game-history.ts")>(
  import.meta.url,
  "../../core/game-history.ts",
  v,
);
export class MahjongGame extends SeatGame<MahjongTable> {
  declare config: typeof config;
  declare createTable: (
    roomId: number,
    roomType: number,
    roomRow: RoomConfig,
  ) => MahjongCreatedTable;
  declare roomInfo: (table: MahjongTable) => MahjongRoomInfo;
  constructor() {
    super(config);
  }
  extraTableFields(row: RoomConfig) {
    const r = roomRules(row);
    return { roomRules: r, ante: r.diFen, carryMin: r.carryMin, playMode: r.playMode };
  }
  roomPolicy(table: MahjongTable) {
    return roomRules(table.cfg);
  }
  params(table: MahjongTable) {
    const r = table.hand?.rules || table.roomRules,
      names = { jsmj: "极速麻将", csmj: "长沙麻将", hzxl: "红中血流" };
    return {
      ...r,
      observed: true,
      gameTime: 28800,
      carryMax: -1,
      carryDefault: 0,
      betTime: 0,
      autoCreate: true,
      openTaxNoLimit: true,
      banEmulator: false,
      gameName: `${names[r.family]}${r.maxPeople === 2 ? "二人" : "四人"}(底注${r.diFen / 100})`,
    };
  }
  buildConf(table: MahjongTable): MahjongConfiguration {
    const r = table.roomRules;
    return {
      roomType: r.family,
      [r.family + "Params"]: this.params(table),
      playMode: r.playMode,
      minPeople: 2,
      maxPeople: r.maxPeople,
      gameRoomConfigId: Number(table.cfg.game_room_config_id),
      roomClassification: r.roomClassification,
      allowCarryOut: true,
      hundredSwitch: false,
    };
  }
  extraRoomInfo(table: MahjongTable): MahjongRoomExtras {
    const r = table.roomRules;
    return {
      [r.family]: this.params(table),
      carryMin: r.carryMin,
      disusePoint: r.carryMin,
      playMode: r.playMode,
      roomClassification: r.roomClassification,
      disbandRoom: false,
      allowCarryOut: true,
      chatHistory: [],
    };
  }
  holdSeatUntilRoundEnd(table: MahjongTable, member: Pick<MahjongMember, "uid">): boolean {
    return table.hand?.players.some((p) => p.uid === member.uid) || false;
  }
  onPlayingSnapshot(ctx: MahjongGameContext): void {
    engine.pushSnapshot(ctx.send, ctx.table, ctx.session);
  }
  onMessage(
    ctx: MahjongGameContext,
    id: number,
    body: MahjongMessage = {},
  ): boolean | Promise<boolean> {
    if (super.onMessage(ctx, id, body)) return true;
    const r = ctx.table.roomRules,
      msg = PROTOCOL[r.family];
    if (id === msg.action) return engine.action(ctx.io, ctx.table, ctx.session.userId, body);
    if (id === 3653 && r.family === "hzxl")
      return engine.exchange(ctx.io, ctx.table, ctx.session.userId, body.cards);
    if (id === 3652 && r.family === "hzxl")
      return engine.chooseQue(ctx.io, ctx.table, ctx.session.userId, body.type);
    if (id === msg.query) {
      const p = ctx.table.hand?.players.find((p) => p.uid === ctx.session.userId);
      // A recorder sees only public discards and the requesting player's hand.
      ctx.send(
        msg.queryPush,
        r.family === "hzxl"
          ? engine.recorder(ctx.table, ctx.session.userId)
          : p
            ? engine.tingMap(ctx.table, p)
            : {},
      );
      return true;
    }
    if (id === msg.history) {
      if (ctx.runtime?.env === "prod")
        return queryNativeHistory(ctx, body).then((data) => {
          ctx.send(msg.historyPush, data);
          return true;
        });
      ctx.send(msg.historyPush, engine.historyPayload(ctx.table, body, ctx.session.userId));
      return true;
    }
    if (id === 5006) {
      this.queueStart(ctx.table);
      return true;
    }
    return false;
  }
  startRound(ctx: MahjongTableContext): boolean {
    return engine.begin(ctx.io, ctx.table);
  }
  playTick(ctx: MahjongTableContext, now: number): void {
    return engine.tick(ctx.io, ctx.table, now);
  }
}
export default new MahjongGame();
