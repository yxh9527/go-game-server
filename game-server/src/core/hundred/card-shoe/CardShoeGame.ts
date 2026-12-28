import type { RoomConfig } from "../../../../../shared/types";
import type { GameContext, TableContext } from "../../game-types";
import type { RoomState, PlayerSession } from "../../../../../shared/types";
import type { HundredCreatedTable } from "../types";
import type {
  CardShoeSettings,
  CardShoeEngine,
  CardShoeHistory,
  CardShoeFields,
  CardShoeCreatedTable,
  CardShoeTable,
  CardShoeContext,
  CardShoeClockContext,
  CardShoeRequest,
  CardShoeBetInput,
} from "./types";
import { HundredGame } from "../HundredGame";
import { SEND, PUSH } from "../../../messages";
import { configuredHundredRooms } from "../subscriptions";
import * as owner from "./table-owner";
import * as bankers from "../banker";
import { boundRoomGame } from "../../../game-release";
import { currentFairCode } from "../../fair/fair-code";
import { cutDeck } from "../../cards/deck";

export class CardShoeGame<
  TTable extends HundredCreatedTable & CardShoeTable = CardShoeCreatedTable,
  TConfig extends CardShoeSettings = CardShoeSettings,
> extends HundredGame {
  declare config: TConfig;
  declare engine: CardShoeEngine<TTable>;
  declare history: CardShoeHistory;
  declare createTable: (roomId: number, roomType: number, roomRow: RoomConfig) => TTable;

  constructor(
    config: TConfig,
    engine: CardShoeEngine<NoInfer<TTable>>,
    history: CardShoeHistory,
  ) {
    super(config);
    this.engine = engine;
    this.history = history;
  }

  extraTableFields(roomRow: RoomConfig): CardShoeFields {
    const playMode = Number(roomRow?.play_mode ?? this.config.defaultPlayMode);
    if (!Number.isInteger(playMode) || !Object.hasOwn(this.config.modes, playMode))
      throw new Error("Unsupported card-shoe playMode");
    const { deck, cutCardIndex } = cutDeck(this.engine.makeShoe(this.config.decks));
    return {
      cutCardIndex,
      totalCardsNum: deck.length,
      remainCardsNum: deck.length,
      cutIndex: this.config.cutIndex,
      collectCardCount: 0,
      dealCardCount: 0,
      dealRealCount: 0,
      supplyState: 1,
      ways: { 1: [], 9: [] },
      deck,
      deckPos: 0,
      lastResult: null,
      playMode,
      state: this.config.modes[playMode].openingDeal?.state ?? this.betState(),
      cardColor: 0,
      roomIndex: Number(roomRow?.room_index || 1),
    };
  }

  canReleaseTable(rawTable: RoomState, nextConfig: CardShoeSettings): boolean {
    const table = rawTable as unknown as CardShoeTable;
    const mode = nextConfig.modes?.[table.playMode];
    // The bound version must still be able to cancel an application, return
    // collateral, or finish an owner's outstanding requests before handover.
    return (!table.hundredBankers?.entries.length || mode?.playerBanker === true) &&
      (!(table.baccaratOwner || table.baccaratOwnerPending || table.shuffleRequested) || mode?.tableOwner === true);
  }

  createAreas() {
    return this.engine.emptyAreas(this.config.odds);
  }

  betOptions(table: RoomState) {
    const options = super.betOptions(table);
    const prices = this.engine.currentOdds(table as unknown as TTable);
    return {
      ...options,
      areas: options.areas
        .filter((area) => prices[area.areaId]?.oddsList.some((n) => n > 0))
        .map((area) => ({ ...area, odds: Math.max(...prices[area.areaId].oddsList) / 100 })),
    };
  }

  buildConf(table: RoomState) {
    return this.engine.roomConf(table as unknown as TTable);
  }

  enterSnapshot(table: RoomState, session: PlayerSession) {
    return this.engine.enterSnapshot(table as unknown as TTable, session);
  }

  lobbyVipTableData(rawTable: RoomState) {
    const table = rawTable as unknown as TTable;
    if (!table.config.modes[table.playMode].tableOwner) return undefined;
    const { bg, dealer } = table.baccaratOwnerSettings ?? table.config.ownerDefaults;
    return {
      bg,
      dealer,
      ...(table.baccaratOwner ? { hostUid: table.baccaratOwner.uid } : {}),
    };
  }

  multiRoomSnapshot(table: RoomState, session: PlayerSession) {
    return (
      this.engine.multiRoomSnapshot?.(table as unknown as TTable, session) ??
      this.enterSnapshot(table, session)
    );
  }

  enter(table: RoomState, session: PlayerSession) {
    super.enter(table, session);
    bankers.bind(table, session);
  }

  siblingRoomPayload(rawTable: RoomState) {
    const table = rawTable as unknown as CardShoeTable;
    return {
      ...super.siblingRoomPayload(table),
      playMode: table.playMode,
      ...this.multiRoomSnapshot(table, { userId: 0, wallet: 0 }),
    };
  }

  placeBet(rawCtx: GameContext, request: unknown = {}, responseId = PUSH.BET_RESPONSE) {
    const ctx = rawCtx as unknown as CardShoeContext<TTable>;
    const body = request as CardShoeRequest;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      ctx.send(responseId, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        code: 1,
        points: ctx.session.wallet,
        customData: 2,
      });
      return false;
    }
    const { table, session } = ctx;
    if (bankers.isBanker(table, session.userId)) {
      ctx.send(responseId, {
        roomType: table.roomType,
        roomId: table.roomId,
        code: 1,
        points: session.wallet,
        customData: body.customData ?? 2,
        myBets: table.playerBets.get(session.userId!) || [],
        errorMsg: bankers.BANKER_BET_ERROR,
      });
      return false;
    }
    if (!owner.canBet(table, session)) {
      ctx.send(responseId, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        code: 1,
        points: ctx.session.wallet,
        customData: body.customData ?? 2,
      });
      return false;
    }
    if (!ctx.table.preparedHand && ctx.table.state === 2)
      this.engine.prepareHand(ctx.io, ctx.table);
    const options = this.betOptions(ctx.table);
    if (
      ctx.table.fairPersistence?.pending.size ||
      (Array.isArray(body.params) &&
        body.params.some(
          (bet: CardShoeBetInput | null) =>
            !Number.isSafeInteger(
              Number(bet?.total) *
                Math.round(
                  (options.areas.find((a) => a.areaId === Number(bet?.areaId))?.odds || 0) * 100,
                ),
            ),
        ))
    ) {
      ctx.send(responseId, {
        roomType: ctx.table.roomType,
        roomId: ctx.table.roomId,
        code: 1,
        points: ctx.session.wallet,
        customData: body.customData ?? 2,
      });
      return false;
    }
    const accepted = super.placeBet(ctx, body, responseId);
    if (accepted) owner.afterBet(ctx);
    return accepted;
  }

  async onMessage(rawCtx: GameContext, id: number, request: unknown = {}) {
    const ctx = rawCtx as unknown as CardShoeContext<TTable>;
    const body = request as CardShoeRequest;
    if (owner.handle(ctx, id, body)) return true;
    const { table } = ctx;
    if (bankers.request(ctx, id, body, table.config.bankerAreas, table.config.modes[table.playMode].playerBanker)) {
      return true;
    }
    if (id === SEND.ENTER) owner.enter(ctx, body);
    if (id === SEND.GR_GET_ALL_ROOMS_REQ) {
      ctx.send(
        PUSH.GR_GET_ALL_ROOMS_RES,
        configuredHundredRooms(ctx.runtime!, this, ctx.session).map((table) => {
          const game = boundRoomGame(table);
          return game?.siblingRoomPayload ? game.siblingRoomPayload(table) : this.siblingRoomPayload(table);
        }),
      );
      return true;
    }
    if (id === SEND.REQUEST_100_RECORD || id === SEND.REQUEST_ONE_RECORD) {
      if (id === SEND.REQUEST_ONE_RECORD) {
        const data = await this.history.detail(ctx, Number(body.currInning));
        if (data) {
          ctx.send(PUSH.RETURN_ONE_RECORD, data);
          return true;
        }
      }
      ctx.send(PUSH.RETURN_100_RECORD, await this.history.list(ctx));
      return true;
    }
    if (id === 6107) {
      ctx.send(PUSH.PLAYER_NUM_CHANGE, {
        roomId: ctx.table.roomId,
        roomType: ctx.table.roomType,
        playerNum: ctx.table.people,
      });
      return true;
    }
    const handled = super.onMessage(ctx, id, body);
    if (id === SEND.ENTER) {
      ctx.send(6243, bankers.list(ctx.table, this.config.bankerAreas));
      if (ctx.table.fairCodes?.has(table.inning)) {
        const code = currentFairCode(table, ctx.session.userId);
        if (code) ctx.io.sendUser(Number(ctx.session.userId), PUSH.DZPK_PUSH_BLOCKCHAIN_NOTIFY, code);
      }
    }
    return handled;
  }

  robotsEnabled(rawTable: RoomState) {
    const table = rawTable as unknown as CardShoeTable;
    return table.config.modes[table.playMode].robots;
  }

  onLeave(ctx: GameContext) {
    owner.leave(ctx);
    bankers.leave(ctx.table, ctx.session);
    return super.onLeave(ctx);
  }

  onCycle(rawCtx: TableContext, cycle: number) {
    const ctx = rawCtx as unknown as CardShoeClockContext<TTable>;
    if (cycle === 0 || cycle === 1) {
      if (!ctx.table.preparedHand) ctx.table.config = this.config;
    }
    if (cycle === 0 || cycle === 1) {
      const task = bankers.boundary(ctx, this.config.bankerAreas);
      if (task?.then) return task.then(() => this.engine.applyCycle(ctx.io, ctx.table, cycle));
    }
    return this.engine.applyCycle(ctx.io, ctx.table, cycle);
  }

  phasesFor(table: RoomState) {
    return this.engine.phasesFor(table as unknown as TTable);
  }

  advanceCycle(rawCtx: TableContext) {
    const table = rawCtx.table as unknown as TTable;
    if (table.fairPersistence?.pending.size) return;
    return super.advanceCycle(rawCtx);
  }

  beforeTick(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as CardShoeClockContext<TTable>;
    if (!ctx.table.preparedHand && !ctx.table.lastResult && [1, 2].includes(ctx.table.state)) {
      ctx.table.config = this.config;
      this.engine.prepareHand(ctx.io, ctx.table);
    }
    if (ctx.table.fairPersistence && !ctx.table.fairPersistence.pending.size &&
        ctx.table.hundredPhaseIndex != null &&
        ctx.table.fairStateInning !== ctx.table.inning &&
        ctx.table.fairCodes?.has(ctx.table.inning) &&
        [1, 2].includes(ctx.table.state)) {
      this.pushState(rawCtx);
    }
  }

  pushState(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as CardShoeClockContext<TTable>;
    const table = ctx.table;
    const fairPending = Boolean(table.fairPersistence?.pending.size);
    // Multi-room snapshot can expose fair-sensitive fields; keep gating that
    // while proof storage is in flight. GAME_STATE must still go out so
    // showdown/settle phase animations (dragon-tiger state 4/6) are not skipped.
    if (!fairPending) {
      if (table.fairCodes?.has(table.inning)) table.fairStateInning = table.inning;
      ctx.io.broadcast(PUSH.MB_SNC_ROOM_STATE, {
        ...this.multiRoomSnapshot(table, { userId: 0, wallet: 0 }),
        customData: 2,
      });
    }
    ctx.io.broadcast(PUSH.GAME_STATE, {
      roomType: table.roomType,
      roomId: table.roomId,
      countDown: Math.max(0, table.phaseEndsAt! - Date.now()),
      state: table.state,
      inning: table.inning,
      ways: this.engine.roadSnapshot(table),
      areaOdds: this.engine.currentOdds(table),
      ...this.engine.publicState(table),
    });
  }
}
