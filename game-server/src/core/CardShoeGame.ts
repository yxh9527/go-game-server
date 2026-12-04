import type { RoomConfig } from "../../../shared/types.ts";
import type { GameContext, TableContext } from "./game-types.ts";
import type { RoomState, PlayerSession } from "../../../shared/types.ts";
import type { HundredCreatedTable } from "./hundred-types.ts";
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
} from "./card-shoe-types.ts";
import { rel } from "../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { HundredGame } = await rel<typeof import("./HundredGame.ts")>(
  import.meta.url,
  "./HundredGame.ts",
  v,
);
const { SEND, PUSH } = await rel<typeof import("../messages.ts")>(
  import.meta.url,
  "../messages.ts",
  v,
);
const { configuredHundredRooms } = await rel<typeof import("./hundred-subscriptions.ts")>(
  import.meta.url,
  "./hundred-subscriptions.ts",
  v,
);
const owner = await rel<typeof import("./hundred-table-owner.ts")>(
  import.meta.url,
  "./hundred-table-owner.ts",
  v,
);
const bankers = await rel<typeof import("./hundred-banker.ts")>(
  import.meta.url,
  "./hundred-banker.ts",
  v,
);

export class CardShoeGame<
  TTable extends HundredCreatedTable & CardShoeTable = CardShoeCreatedTable,
  TConfig extends CardShoeSettings = CardShoeSettings,
> extends HundredGame {
  declare config: TConfig;
  declare engine: CardShoeEngine<TConfig, TTable>;
  declare history: CardShoeHistory;
  declare createTable: (roomId: number, roomType: number, roomRow: RoomConfig) => TTable;

  constructor(
    config: TConfig,
    engine: CardShoeEngine<TConfig, NoInfer<TTable>>,
    history: CardShoeHistory,
  ) {
    super(config);
    this.engine = engine;
    this.history = history;
  }

  extraTableFields(roomRow: RoomConfig): CardShoeFields {
    const playMode = Number(roomRow?.play_mode || 0);
    if (!Number.isInteger(playMode) || !Object.hasOwn(this.config.modeNames, playMode))
      throw new Error("Unsupported card-shoe playMode");
    const decks = this.config.decks || 8;
    const deck = this.engine.makeShoe(decks);
    return {
      totalCardsNum: decks * 52,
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
      state: playMode === 3 ? 1 : 2,
      cardColor: 0,
      roomIndex: Number(roomRow?.room_index || 1),
    };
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
    if (!owner.canBet(ctx.table, ctx.session) || bankers.isBanker(ctx.table, ctx.session.userId)) {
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
      Array.isArray(body.params) &&
      body.params.some(
        (bet: CardShoeBetInput | null) =>
          !Number.isSafeInteger(
            Number(bet?.total) *
              Math.round(
                (options.areas.find((a) => a.areaId === Number(bet?.areaId))?.odds || 0) * 100,
              ),
          ),
      )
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
    if (bankers.request(ctx, id, body, this.config.bankerAreas, ctx.table.playMode !== 4))
      return true;
    if (id === SEND.ENTER) owner.enter(ctx, body);
    if (id === SEND.GR_GET_ALL_ROOMS_REQ) {
      ctx.send(
        PUSH.GR_GET_ALL_ROOMS_RES,
        configuredHundredRooms(ctx.runtime!, this, ctx.session).map((t) =>
          this.siblingRoomPayload(t),
        ),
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
    if (id === SEND.ENTER) ctx.send(6243, bankers.list(ctx.table, this.config.bankerAreas));
    return handled;
  }

  robotsEnabled(rawTable: RoomState) {
    const table = rawTable as unknown as CardShoeTable;
    return table.playMode !== 4;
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

  beforeTick(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as CardShoeClockContext<TTable>;
    this.engine.migrateTable(ctx.table, this.config);
    if (!ctx.table.preparedHand && !ctx.table.lastResult && [1, 2].includes(ctx.table.state)) {
      ctx.table.config = this.config;
      this.engine.prepareHand(ctx.io, ctx.table);
    }
  }

  pushState(rawCtx: TableContext) {
    const ctx = rawCtx as unknown as CardShoeClockContext<TTable>;
    const table = ctx.table;
    ctx.io.broadcast(PUSH.MB_SNC_ROOM_STATE, {
      ...this.multiRoomSnapshot(table, { userId: 0, wallet: 0 }),
      customData: 2,
    });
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
