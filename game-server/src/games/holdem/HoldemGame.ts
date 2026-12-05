import type { RoomConfig } from "../../../../shared/types";
import type {
  HoldemGameContext,
  HoldemTableContext,
  HoldemEntryTable,
  HoldemMessage,
  HoldemBlindExports,
  HoldemRoomInfo,
  HoldemSeat,
} from "./types";
import config from "./config";
import { SEND, PUSH } from "../../messages";
import { SeatGame } from "../../core/seat/SeatGame";
import { playerPanel } from "./player-panel";
import * as engine from "./engine";
import { holdemRoomSettings, assertHoldemPlayable } from "../../../../shared/holdem-room";
import { initializeCritical } from "./critical";
import * as tournamentBlinds from "../../../../shared/tournament-blinds";
import { queryHoldemReplay } from "../../../../shared/holdem-replay-store";
import { captureReport } from "./history";

const { blindAt, tournamentRestSeconds } = tournamentBlinds as unknown as HoldemBlindExports;

export class HoldemGame extends SeatGame<HoldemEntryTable> {
  readonly playerPanel = playerPanel;
  readonly captureReport = captureReport;
  readonly developmentHistory = {
    priority: 4,
    unscoped: true,
    accepts: (table: HoldemEntryTable) => Number(table.roomType) === 19,
    read: engine.texasHistoryDetail,
  };
  declare config: typeof config;
  // The shared factory applies extraTableFields and roomInfo applies
  // extraRoomInfo. Narrow those existing views without replacing either hook.
  declare createTable: (roomId: number, roomType: number, roomRow: RoomConfig) => HoldemEntryTable;
  declare roomInfo: (table: HoldemEntryTable) => HoldemRoomInfo;
  constructor() {
    super(config);
  }

  extraTableFields(roomRow: RoomConfig) {
    assertHoldemPlayable(roomRow);
    const fields = {
      ...holdemRoomSettings(roomRow),
      criticalFlag: Number(roomRow?.room_type) !== 101 && holdemRoomSettings(roomRow).criticalFlag,
      playMode: engine.holdemPlayMode(roomRow),
    };
    initializeCritical(fields);
    return fields;
  }

  buildConf(table: HoldemEntryTable) {
    if (table.mtt)
      return {
        ...engine.texasConf(table),
        ...engine.dzpkParams(table),
        roomType: 19,
        isMtt: true,
        mttId: table.mtt.id,
        gameRoomConfigId: 0,
        playMode: 0,
        allowCarryOut: false,
        hundredSwitch: false,
      };
    return engine.texasConf(table);
  }

  extraRoomInfo(table: HoldemEntryTable) {
    return {
      playMode: table.playMode,
      dzpk: engine.dzpkParams(table),
    };
  }

  defaultBuyIn(table: HoldemEntryTable) {
    if (table.playMode === 9) return Math.max(table.carryMin, table.aofBet);
    return Math.max(table.carryMin, table.bigBlind * this.config.buyInBb);
  }

  seated(table: HoldemEntryTable): HoldemSeat[] {
    const members = super.seated(table) as HoldemSeat[];
    return table.playMode === 9 ? members.filter((p) => p.point >= table.aofBet) : members;
  }

  shouldStandAfterRound(table: HoldemEntryTable, member: HoldemSeat): boolean {
    return (
      super.shouldStandAfterRound(table, member) ||
      (table.playMode === 9 && member.point < table.aofBet)
    );
  }

  onLoginRoom(ctx: HoldemGameContext) {
    ctx.send(PUSH.DZPK_PUSH_GAME_SETTING, { result: true, type: 0 });
    super.onLoginRoom(ctx);
    if (ctx.table.mtt) {
      ctx.send(4110, {
        mttId: ctx.table.mtt.id,
        championshipName: ctx.table.mtt.config.name || "[]",
        delayRegisterLevel: ctx.table.mtt.config.lateLevel || 0,
        reBuyTime: ctx.table.mtt.config.rebuyLimit || 0,
      });
      ctx.send(
        4199,
        Math.max(
          0,
          Number(ctx.table.mtt.config.rebuyLimit || 0) -
            (ctx.table.mtt.reentries?.get(ctx.session.userId!) || 0),
        ),
      );
      ctx.send(20009, blindAt(ctx.table.mtt.config, Date.now(), ctx.table.mtt.clock));
      if (ctx.table.mtt.clock?.pauseRequested) ctx.send(20013);
      if (ctx.table.mtt.clock?.waitingIndex != null) {
        const seconds = tournamentRestSeconds(ctx.table.mtt.clock);
        ctx.send(seconds > 0 ? 20014 : 20013, seconds > 0 ? seconds : undefined);
      }
      const result = ctx.table.mtt.finalResults?.get(ctx.session.userId!);
      if (result) ctx.send(20010, result);
    }
  }

  onPlayingSnapshot(ctx: HoldemGameContext) {
    engine.pushPlayingSnapshot(ctx.send, ctx.table, ctx.session);
  }

  onMessage(
    ctx: HoldemGameContext,
    msgid: number,
    payload: HoldemMessage,
  ): boolean | Promise<boolean> {
    const common = super.onMessage(ctx, msgid, payload);
    if (common) return common;
    if (msgid === SEND.LOGIN_ROOM) {
      this.onLoginRoom(ctx);
      return true;
    }
    if (msgid === SEND.DZPK_SEND_ACTION) {
      engine.onTexasAction(ctx.io, ctx.table, ctx.session, payload || {});
      return true;
    }
    if (msgid === SEND.DZPK_HAND_CARD_REQ) {
      engine.onHandCardReq(ctx.send, ctx.table, ctx.session);
      return true;
    }
    if (msgid === SEND.DZPK_SHOW_CARD_REQ) {
      engine.onShowCardReq(ctx.send, ctx.table, ctx.session, payload || {});
      return true;
    }
    if (msgid === SEND.GTO_REQ) {
      engine.onGtoReq(ctx.send, payload || {});
      return true;
    }
    if (msgid === SEND.DZPK_SEND_GAME_BACK_REQ) {
      if (ctx.runtime?.env === "prod")
        return queryHoldemReplay(
          ctx.runtime,
          {
            userId: ctx.session.userId,
            agentId: ctx.session.agentId,
            currency: ctx.session.currency,
          },
          {
            ...payload,
            roomId: ctx.table.roomId,
            roomType: ctx.table.roomType,
            roomCreatedAt: ctx.table.createdAt,
            beginNum: payload?.beginNum ?? -1,
            endNum: payload?.endNum ?? -1,
          },
        ).then((data) => {
          ctx.send(PUSH.DZPK_PUSH_GAME_BACK_MSG, data);
          return true;
        });
      // Only development has room-local in-memory history. Production replay
      // must be served through data-center/Redis once its replay query contract
      // is available; never expose a process-local partial history there.
      const table = ctx.runtime?.env === "dev" ? ctx.table : { ...ctx.table, history: [] };
      ctx.send(PUSH.DZPK_PUSH_GAME_BACK_MSG, engine.texasHistoryPayload(table, payload || {}));
      return true;
    }
    return false;
  }

  startRound(ctx: HoldemTableContext) {
    if (ctx.table.mtt) {
      if (ctx.table.mtt.clock?.waitingIndex != null) return;
      const blind = blindAt(ctx.table.mtt.config, Date.now(), ctx.table.mtt.clock);
      Object.assign(ctx.table, {
        smallBlind: blind.smallBlind,
        bigBlind: blind.bigBlind,
        initialBet: blind.ante,
        ante: blind.ante,
      });
      ctx.table.mtt.level = blind.index;
      ctx.io.broadcast(20009, blind);
    }
    return engine.beginHand(ctx.io, ctx.table);
  }

  playTick(ctx: HoldemTableContext, now: number) {
    return engine.tickPlaying(ctx.io, ctx.table, now);
  }

  abandonIfPlaying(ctx: HoldemGameContext, member: Pick<HoldemSeat, "uid">) {
    engine.foldIfPlaying(ctx.io, ctx.table, member.uid);
  }
}

export default new HoldemGame();
