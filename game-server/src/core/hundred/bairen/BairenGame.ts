import type { GameContext, TableContext } from "../../game-types";
import type { RoomState, PlayerSession } from "../../../../../shared/types";
import type { RoomConfig } from "../../../../../shared/types";
import type { HundredBet } from "../types";
import type {
  BairenSettings,
  BairenTable,
  BairenContext,
  BairenClockContext,
  BairenRequest,
  BairenSession,
  BairenEntryEngine,
  BairenRulesForRoom,
  BairenEnginePlayerHost,
  BairenEngineIO,
} from "./types";
import type { NativeHistoryContext } from "../../../../../shared/native-history-types";
import { HundredGame } from "../HundredGame";
import { SEND, PUSH } from "../../../messages";
import { configuredHundredRooms } from "../subscriptions";
import { queryHundredHistory } from "../../history/game-history";
import { boundRoomGame } from "../../../game-release";

export class BairenGame<
  TTable extends BairenTable = BairenTable,
  TConfig extends BairenSettings = BairenSettings,
> extends HundredGame {
  declare config: TConfig;
  declare engine: BairenEntryEngine;
  declare rulesForRoom: BairenRulesForRoom<TConfig>;
  declare createTable: (roomId: number, roomType: number, row: RoomConfig) => TTable;

  constructor(config: TConfig, engine: BairenEntryEngine, roomRules: BairenRulesForRoom<TConfig>) {
    super(config);
    this.engine = engine;
    this.rulesForRoom = roomRules;
  }
  get roomType() {
    return this.roomTypes[0];
  }

  extraTableFields(row: RoomConfig) {
    const rules = this.rulesForRoom(row, this.config);
    return {
      rules,
      playMode: rules.playMode,
      state: this.engine.PHASE.IDLE,
      inning: 1,
      people: 0,
      visitors: new Set<number>(),
      playerSessions: new Map<number, BairenSession>(),
      playerBets: new Map<number, HundredBet[]>(),
      totalBetsByArea: Object.fromEntries(Object.keys(rules.betAreaOdds).map((id) => [id, 0])),
      ways: this.config.initialWays(),
      boardTypeStats: {},
      typeHistory: [],
      systemInningScore: 0,
      systemTodayTotalScore: 0,
      cardColor: 0,
      phaseEndsAt: 0,
      hand: null,
    };
  }

  buildConf(rawTable: RoomState) {
    const table = rawTable as unknown as BairenTable;
    return {
      roomType: this.roomType,
      gameRoomConfigId: table.rules.gameRoomConfigId,
      playMode: table.rules.playMode,
      hundredSwitch: false,
      hundredParams: {
        gameName: table.rules.gameName,
        gameRoomConfigId: table.rules.gameRoomConfigId,
        maxBet: table.rules.maxBet,
        betAreaOdds: this.engine.configuredOdds(table),
      },
    };
  }

  enterSnapshot(table: RoomState, session: PlayerSession) {
    return this.engine.roomSnapshot(table as unknown as BairenTable, session);
  }

  placeBet(ctx: GameContext, body: unknown, responseId = PUSH.BET_RESPONSE) {
    return this.engine.acceptBet(ctx as unknown as BairenEnginePlayerHost, body, responseId);
  }

  onJoin(rawCtx: GameContext) {
    const ctx = rawCtx as unknown as BairenContext;
    super.onJoin(ctx);
    if (ctx.session) {
      const added = !ctx.table.visitors.has(Number(ctx.session.userId));
      this.enter(ctx.table, ctx.session);
      ctx.session.hundredRoomIds ||= new Set();
      ctx.session.hundredRoomIds.add(Number(ctx.table.roomId));
      if (added)
        ctx.io.broadcast(PUSH.PLAYER_NUM_CHANGE, {
          roomType: this.roomType,
          roomId: ctx.table.roomId,
          playerNum: ctx.table.people,
        });
    }
  }

  onLoginRoom(rawCtx: GameContext) {
    const ctx = rawCtx as unknown as BairenContext;
    ctx.table.playerSessions.set(Number(ctx.session.userId), ctx.session);
    ctx.send(PUSH.ENTER_RESPONSE, this.enterSnapshot(ctx.table, ctx.session));
  }

  configuredRooms(ctx: GameContext) {
    const { runtime, table, session } = ctx;
    const list = configuredHundredRooms(runtime!, this, session);
    if (!list.some((row) => Number(row.roomId) === Number(table.roomId))) list.unshift(table);
    return list as unknown as BairenTable[];
  }

  onMessage(rawCtx: GameContext, id: number, request: unknown = {}) {
    const ctx = rawCtx as unknown as BairenContext;
    const body = request as BairenRequest;
    const { runtime, table, session } = ctx;
    if (id === SEND.GR_GET_ALL_ROOMS_REQ) {
      ctx.send(
        PUSH.GR_GET_ALL_ROOMS_RES,
        this.configuredRooms(ctx).map((room) => {
          const game = boundRoomGame(room);
          return game?.siblingRoomPayload ? game.siblingRoomPayload(room) : this.siblingRoomPayload(room);
        }),
      );
      return true;
    }
    if (id === SEND.REQUEST_100_RECORD || id === SEND.REQUEST_ONE_RECORD) {
      if (runtime!.env === "prod")
        return (async () => {
          if (id === SEND.REQUEST_ONE_RECORD) {
            const detail = await queryHundredHistory(
              ctx as unknown as NativeHistoryContext,
              Number(body.currInning),
            );
            if (detail) {
              ctx.send(PUSH.RETURN_ONE_RECORD, detail);
              return true;
            }
          }
          ctx.send(
            PUSH.RETURN_100_RECORD,
            await queryHundredHistory(ctx as unknown as NativeHistoryContext),
          );
          return true;
        })();
      if (id === SEND.REQUEST_ONE_RECORD) {
        const detail = this.engine.historyDetail(table, session.userId, Number(body.currInning));
        if (detail) {
          ctx.send(PUSH.RETURN_ONE_RECORD, detail);
          return true;
        }
      }
      // Missing/expired details refresh the authorized list instead of sending
      // a partial card object that the original renderer cannot consume.
      ctx.send(PUSH.RETURN_100_RECORD, this.engine.historyList(table, session.userId));
      return true;
    }
    return super.onMessage(ctx, id, request);
  }

  tick(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as BairenClockContext;
    const table = ctx.table;
    if (table.hundredCycleTask) return table.hundredCycleTask;
    // New rounds adopt current public game policy, while each hand keeps its
    // already accepted reserve factor and odds through settlement retries.
    table.config = this.config;
    const ticking = this.engine.tick(ctx.io as unknown as BairenEngineIO, table, Date.now(), {
      ...ctx,
      gameConfig: this.config,
    });
    if (ticking?.then) {
      const task = Promise.resolve(ticking)
        .then(() => this.tickRobots(ctx))
        .finally(() => {
          if (table.hundredCycleTask === task) table.hundredCycleTask = null;
        });
      table.hundredCycleTask = task;
      return task;
    }
    this.tickRobots(ctx);
    return ticking as undefined;
  }

  pushState(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as BairenClockContext;
    ctx.io.broadcast(
      PUSH.MB_SNC_ROOM_STATE,
      this.engine.roomSnapshot(ctx.table, { userId: 0, wallet: 0 }),
    );
  }
}
