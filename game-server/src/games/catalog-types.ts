import type { SeatFundingMode, SeatFundingRule } from "../core/seat/funding-policy";
import type {
  GameDefinition,
  GameKind,
  RoomConfig,
  RoomState,
  RoomMember,
  PlayerSession,
} from "../../../shared/types";
import type { GameContext, TableContext, GameTask } from "../core/game-types";
import type { SeatFundingOptions } from "../core/seat/types";
import type { NativeHistoryAdapter } from "../core/history/native-history";
import type { DevelopmentHistoryProvider } from "../core/history/handler-display-types";
import type { ReportCaptureContext } from "../core/history/user-center-report-types";
import type { PlayerPanelDirectory } from "../core/history/player-panel-types";
import type { SmartBetPolicy } from "../core/hundred/smart-bet-types";
import type { ScratchSettings } from "../core/scratch/types";
import type { ScratchTicketRules } from "../core/scratch/ticket-rules";

/** The cross-game registry still owns legacy RoomState objects. This contract
 * names the shared dispatcher hooks; each concrete game keeps its own table. */
export interface CatalogGame {
  id: string;
  kind: GameKind;
  roomTypes: number[];
  config: GameDefinition;
  readonly smartBet?: SmartBetPolicy;
  createTable(roomId: number, roomType: number, row: RoomConfig): RoomState;
  buildConf(table: RoomState): {
    roomType?: string | number;
    playMode?: number;
    [field: string]: unknown;
  };
  onJoin(ctx: GameContext<RoomState>): void;
  onLoginRoom(ctx: GameContext<RoomState>): void;
  onMessage(
    ctx: GameContext<RoomState>,
    id: number,
    payload?: unknown,
  ): boolean | void | Promise<unknown>;
  tick(ctx: TableContext<RoomState>): GameTask;
  onLeave(ctx: GameContext<RoomState>): number;
  onDisconnect?(ctx: GameContext<RoomState>): boolean;
  // The generic cash-table caller selects these only for seat games. Other
  // game families are loaded through the same legacy dispatcher boundary.
  sit?(
    table: RoomState,
    session: PlayerSession,
    host: unknown,
    opts?: SeatFundingOptions,
  ): RoomMember | null | undefined;
  onSitDown?(ctx: GameContext<RoomState>): void;
  onCarryScore?(ctx: GameContext<RoomState>): void;
  afterRound?(ctx: TableContext<RoomState>): void | Promise<unknown>;
  canExitRoom?(table: RoomState, session: PlayerSession): boolean;
  beforeLeave?(ctx: GameContext<RoomState>): void | Promise<unknown>;
  multiRoomSnapshot?(table: RoomState, session: PlayerSession): unknown;
  enterSnapshot?(table: RoomState, session: PlayerSession): unknown;
  siblingRoomPayload?(table: RoomState): unknown;
  multiBet?(ctx: GameContext<RoomState>, body: unknown): unknown;
}
export interface CatalogHundredOptions {
  minBet: number;
  maxBet: number;
  areas: { areaId: number; odds: number }[];
}
export interface CatalogHundredGame extends CatalogGame {
  kind: "hundred";
  matchesRoomMode(configured: unknown, requested: unknown): boolean;
  canReleaseTable?(table: RoomState, nextConfig: GameDefinition): boolean;
  enter(table: RoomState, session: PlayerSession): void;
  enterSnapshot(table: RoomState, session: PlayerSession): CatalogHundredSnapshot;
  phasesFor?(table: RoomState): { state: number; [field: string]: unknown }[];
  betOptions(table: RoomState): CatalogHundredOptions;
  betState(): number;
  placeBet(
    ctx: GameContext<RoomState>,
    body: unknown,
    messageId?: number,
  ): boolean | Promise<boolean>;
  engine: {
    PHASE?: Record<string, number>;
    beginRound?(io: unknown, table: RoomState, now: number, rng?: () => number): GameTask;
    prepareHand?(io: unknown, table: RoomState): unknown;
    cancelBets?(ctx: unknown, body: unknown): boolean | Promise<boolean>;
    applyCycle?(io: unknown, table: RoomState, cycle: number): GameTask;
    tick(io: unknown, table: RoomState, now: number, ctx?: unknown): GameTask;
    settleRound(ctx: unknown): GameTask;
  };
}
export interface CatalogHundredSnapshot {
  points?: number;
  inning?: number;
  areaOdds?: Record<number, unknown>;
  winningAreas?: number[];
  hundredParams?: { betAreaOdds: Record<number, { odds: number }> };
  [field: string]: unknown;
}
export interface CatalogSeatGame extends CatalogGame {
  kind: "normal";
  config: GameDefinition & { seatFunding?: SeatFundingRule };
  seatFundingMode(playMode: number): SeatFundingMode;
  playerPanel?: PlayerPanelDirectory;
  nativeHistory?: NativeHistoryAdapter;
  captureReport?(context: ReportCaptureContext): object;
  developmentHistory?: DevelopmentHistoryProvider;
}
export interface CatalogSlotsGame extends CatalogGame {
  kind: "slots";
  config: ScratchSettings;
  readonly ticketRules: ScratchTicketRules;
}
export type CatalogEntry = CatalogSeatGame | CatalogHundredGame | CatalogSlotsGame;
export interface GameCatalog {
  list: CatalogEntry[];
  byRoomType: Map<number, CatalogEntry>;
}
