import type { RoomConfig } from "../../../../shared/types";
import type {
  ZjhTable,
  ZjhSeat,
  ZjhGameContext,
  ZjhTableContext,
  ZjhCreatedTable,
  ZjhRoomInfo,
} from "./types";

import { SEND, PUSH } from "../../messages";
import { ZJH_OP, ZJH_SEND } from "./messages";
import config, { roomRules } from "./config";
import { SeatGame } from "../../core/seat/SeatGame";
import { playerPanel } from "./player-panel";
import * as engine from "./engine";
import { nativeHistory, captureReport } from "./history";

export class ZjhGame extends SeatGame<ZjhTable> {
  readonly playerPanel = playerPanel;
  readonly nativeHistory = nativeHistory;
  readonly captureReport = captureReport;
  readonly developmentHistory = { priority: 1, read: engine.historyDetail };
  declare config: typeof config;
  // Preserve the shared method references; only narrow the initialized views.
  declare createTable: (roomId: number, roomType: number, roomRow: RoomConfig) => ZjhCreatedTable;
  declare roomInfo: (table: ZjhTable) => ZjhRoomInfo;
  constructor() {
    super(config);
  }

  extraTableFields(roomRow: RoomConfig) {
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(
        typeof roomRow?.payload === "string" ? roomRow.payload : "{}",
      );
      if (parsed !== null && typeof parsed === "object")
        payload = parsed as Record<string, unknown>;
    } catch {}
    const nested = payload.ctjhParams;
    const params: Record<string, unknown> = {
      ...payload,
      ...(nested !== null && typeof nested === "object" ? nested : {}),
      ...(roomRow || {}),
    };
    const n = (key: string, fallback: number): number => {
      const value = Number(params[key]);
      return Number.isFinite(value) && value > 0 ? value : fallback;
    };
    return {
      roomRules: roomRules(roomRow),
      ante: n("ante", this.config.defaultAnte),
      carryMin: n("carry_min", this.config.defaultCarryMin),
      forceShowCard:
        roomRow?.force_show_card === undefined
          ? this.config.forceShowCard
          : Number(roomRow.force_show_card) === 1,
      forceShowType: [0, 1, 2].includes(Number(params.force_show_type ?? params.forceShowType))
        ? Number(params.force_show_type ?? params.forceShowType)
        : 1,
      playMode: n("play_mode", 3),
      betTime: n("bet_time", n("betTime", this.config.betTime)),
      maxRounds: Math.floor(n("max_rounds", n("maxRounds", this.config.maxRounds))),
      roomClassification: n("room_classification", n("roomClassification", 2)),
      history: [],
    };
  }

  roomPolicy(table: ZjhTable) {
    return roomRules(table?.cfg, table);
  }

  shouldStandAfterRound(table: ZjhTable, member: Pick<ZjhSeat, "point">): boolean {
    return member.point <= this.roomPolicy(table).disusePoint;
  }

  buildConf(table: ZjhTable) {
    return engine.zjhConf(table);
  }

  extraRoomInfo(table: ZjhTable) {
    return engine.extraRoomInfo(table);
  }

  defaultBuyIn(table: ZjhTable): number {
    return Math.max(table.carryMin, table.ante * this.config.buyInMultiple);
  }

  canQuickChangeDuringHand(table: ZjhTable, member: ZjhSeat): boolean {
    // A comparison loss also sets folded but still owns the comparison animation.
    return engine.participants(table).some((p) =>
      p === member && p.folded && p.lastOperation === ZJH_OP.FOLD,
    );
  }

  holdSeatUntilRoundEnd(table: ZjhTable, member: Pick<ZjhSeat, "uid">): boolean {
    // Comparison losers and winners are final for that action, but the native
    // animation has not finished. Shared settlement owns their delayed payout.
    return Boolean(
      table.hand?.comparisonPause && engine.participants(table).some((p) => p.uid === member.uid),
    );
  }

  onLoginRoom(ctx: ZjhGameContext): void {
    ctx.send(PUSH.DZPK_PUSH_GAME_SETTING, { result: true, type: 0 });
    super.onLoginRoom(ctx);
  }

  onPlayingSnapshot(ctx: ZjhGameContext): void {
    engine.pushPlayingSnapshot(ctx.send, ctx.table, ctx.session);
  }

  onMessage(
    ctx: ZjhGameContext,
    msgid: number,
    payload: Record<string, unknown> = {},
  ): boolean | Promise<boolean> {
    const common = super.onMessage(ctx, msgid, payload);
    if (common) return common;
    if (msgid === SEND.LOGIN_ROOM) {
      this.onLoginRoom(ctx);
      return true;
    }
    if (msgid === ZJH_SEND.ACTION) {
      const result = engine.onZjhAction(ctx.io, ctx.table, ctx.session, payload || {});
      if (result && typeof (result as Promise<void>).then === "function") {
        return (result as Promise<void>).then(() => true);
      }
      return result !== false;
    }
    if (msgid === ZJH_SEND.HAND_CARD) {
      engine.onHandCardReq(ctx.send, ctx.table, ctx.session);
      return true;
    }
    if (msgid === ZJH_SEND.SHOW_CARD) {
      engine.onShowCardReq(ctx.send, ctx.table, ctx.session, payload || {});
      return true;
    }
    if (msgid === ZJH_SEND.GAME_BACK) {
      ctx.send(
        3746,
        engine.historyPayload(ctx.table, payload || {}, ctx.session.userId),
      );
      return true;
    }
    return false;
  }

  startRound(ctx: ZjhTableContext): void {
    return engine.beginHand(ctx.io, ctx.table);
  }

  playTick(ctx: ZjhTableContext, now: number): void | Promise<void> {
    return engine.tickPlaying(ctx.io, ctx.table, now);
  }

  abandonIfPlaying(ctx: ZjhGameContext, member: Pick<ZjhSeat, "uid">): void {
    engine.foldIfPlaying(ctx.io, ctx.table, member.uid, true);
  }
}

export default new ZjhGame();
