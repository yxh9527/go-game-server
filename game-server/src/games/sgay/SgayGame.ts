import type { RoomConfig } from "../../../../shared/types.ts";
import type {
  SgayTable,
  SgayMember,
  SgayGameContext,
  SgayTableContext,
  SgayEntryRoomInfo,
  SgayCreatedTable,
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

export class SgayGame extends SeatGame<SgayTable> {
  declare config: typeof config;
  // Keep the inherited factory; only describe its initialized concrete result.
  declare createTable: (roomId: number, roomType: number, roomRow: RoomConfig) => SgayCreatedTable;
  constructor() {
    super(config);
  }
  extraTableFields(row: RoomConfig) {
    const r = roomRules(row);
    return { roomRules: r, ante: r.ante, carryMin: r.carryMin, playMode: 0, history: [] };
  }
  roomPolicy(table: SgayTable) {
    return roomRules(table.cfg);
  }
  params(table: SgayTable) {
    const r = table.hand?.rules || table.roomRules;
    return {
      ...r,
      playerCount: 7,
      observed: true,
      gameTime: 28800,
      gameStartNum: 2,
      carryMax: -1,
      carryDefault: 0,
      betTime: 0,
      autoCreate: true,
      openTaxNoLimit: true,
      gameName: `三公暗一(底注${r.ante / 100})`,
    };
  }
  buildConf(table: SgayTable) {
    return {
      roomType: "sgya",
      sgyaParams: this.params(table),
      playMode: 0,
      minPeople: 2,
      maxPeople: 7,
      gameRoomConfigId: Number(table.cfg!.game_room_config_id),
      roomClassification: table.roomRules.roomClassification,
      allowCarryOut: true,
      hundredSwitch: false,
    };
  }
  extraRoomInfo(table: SgayTable) {
    return {
      sgya: this.params(table),
      playMode: 0,
      gameState: engine.gameState(table),
      roomClassification: table.roomRules.roomClassification,
      allowCarryOut: true,
      chatHistory: [],
    };
  }
  roomInfo(table: SgayTable): SgayEntryRoomInfo {
    // The inherited projection merges this entry's extraRoomInfo first.
    const info = super.roomInfo(table) as SgayEntryRoomInfo;
    // Sgay.inningInfo subtracts xiaZhuData from the preceding 2206 balance.
    // Send opening chips in this network copy; the resident balance is net.
    const hand = table.hand;
    if (hand)
      info.memberList = info.memberList.map((member) => {
        const p = hand.players.find((p) => p.uid === member.uid);
        return p ? { ...member, point: p.member.point + (p.bet || 0) } : member;
      });
    return info;
  }
  holdSeatUntilRoundEnd(table: SgayTable, member: Pick<SgayMember, "uid">): boolean {
    return table.hand?.players.some((p) => p.uid === member.uid) || false;
  }
  onLoginRoom(ctx: SgayGameContext) {
    ctx.session.sgayHydrateUntil = Date.now() + 2000;
    super.onLoginRoom(ctx);
  }
  onPlayingSnapshot(ctx: SgayGameContext) {
    engine.pushSnapshot(ctx.send, ctx.table, ctx.session);
  }
  onMessage(
    ctx: SgayGameContext,
    id: number,
    body: Record<string, unknown> = {},
  ): boolean | Promise<boolean> {
    if (super.onMessage(ctx, id, body)) return true;
    if (id === SEND.ACTION) {
      if ((body.uid != null && Number(body.uid) !== ctx.session.userId) || body.operation !== 1)
        return false;
      return engine.bet(ctx.io, ctx.table, ctx.session.userId, body.operationData);
    }
    if (id === SEND.SHOW) {
      if (
        body.isShow !== true ||
        typeof body.card !== "number" ||
        !Number.isInteger(body.card) ||
        body.card < 0 ||
        body.card > 51
      )
        return false;
      return engine.show(ctx.io, ctx.table, ctx.session.userId, body);
    }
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
    if (id === 3174) {
      const p = ctx.table.hand?.players.find((p) => p.uid === ctx.session.userId);
      ctx.send(3282, {
        handCard: p ? engine.visibleCards(ctx.table, p, ctx.session.userId) : [],
        commonCard: [],
      });
      return true;
    }
    return false;
  }
  startRound(ctx: SgayTableContext) {
    return engine.begin(ctx.io, ctx.table);
  }
  playTick(ctx: SgayTableContext, now: number) {
    return engine.tick(ctx.io, ctx.table, now);
  }
}
export default new SgayGame();
