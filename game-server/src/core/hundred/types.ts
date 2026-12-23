import type { GameTableSeed, GameContext, TableContext } from "../game-types";
import type { SeatFundingSession } from "../seat/types";
import type { HundredRobotTable } from "../robot/types";
import type {
  GameKind,
  GameRuntime,
  RoomConfig,
  RoomState,
  PlayerSession,
  GameTable,
} from "../../../../shared/types";
import type { MessageSession, MessageSocket } from "../../types";
import type { CardShoeHistoryDetail, CardPayoutResult } from "./card-shoe/types";

export interface HundredPhase {
  state: number;
  cycle: number;
  seconds: number;
  skip?: boolean;
}
export interface HundredSettings extends Readonly<Record<string, unknown>> {
  id: string;
  kind: "hundred";
  roomTypes: number[];
  defaultPlayMode: number;
  confRoomType?: string | number;
  odds?: Readonly<Record<number, unknown>>;
  rejectZeroOdds?: boolean;
  minBet?: unknown;
  defaultMaxBet?: unknown;
  tickCycle?: number;
  timedPhases?: HundredPhase[];
  hundredRobotBehavior?: unknown;
}
export interface HundredBet {
  areaId: number;
  total: number;
}
export interface HundredSnapshot {
  roomType: number;
  roomId: number;
  inning: number;
  state: number | string;
  points?: number;
  myBets?: HundredBet[];
  totalBetsByArea: HundredBet[] | Record<number, number>;
}
export interface HundredRequest {
  roomId?: unknown;
  roomType?: unknown;
  customData?: unknown;
  params?: unknown;
}
export interface HundredTable extends HundredRobotTable {
  gameId: string;
  agentId?: number;
  roomIndex: number;
  tick: number;
  cfg: { hundred_min_bet?: unknown; hundred_max_bet?: unknown; robot_behavior?: unknown };
  rules?: { betAreaOdds?: Readonly<Record<number, unknown>>; minBet?: unknown; maxBet?: unknown };
  playerBets: Map<number, HundredBet[]>;
  playerSessions: Map<number, SeatFundingSession>;
  visitors: Set<number>;
  totalBetsByArea: HundredBet[] | Record<number, number>;
  phaseEndsAt?: number;
  hundredPhaseIndex?: number;
  hundredCycleTask?: Promise<void> | null;
  closing?: boolean;
  retired?: boolean;
  hand?: object | null;
  hundredBankers?: { task?: unknown };
  smartTasks?: ReadonlyMap<unknown, { userId: number; status: string }>;
}
export type HundredCreatedTable = HundredTable & GameTableSeed;
export type HundredContext = Omit<GameContext<HundredTable>, "session" | "runtime"> & {
  session: SeatFundingSession;
  runtime?: {
    env?: string;
    userCenterState?: {
      outgoing: ReadonlyMap<unknown, unknown>;
      roomOutgoing?: ReadonlyMap<unknown, unknown>;
    };
  };
};
export type HundredClockContext = Omit<TableContext<HundredTable>, "runtime"> & {
  runtime?: { registry?: { getTable?(id: number, agentId?: number, gameId?: string): unknown } };
};

export interface HundredRoutingSession extends HundredSubscriptionSession {
  roomId?: number;
  gameId?: string;
  inRoom?: boolean;
  roomHydrating?: boolean;
  wallet?: number;
}
export interface HundredRoutingPayload extends HundredSubscriptionRequest, Record<string, unknown> {
  roomId?: unknown;
  gameRoomId?: unknown;
  faceValue?: unknown;
}
/** Capabilities are supplied by the original selected game for each branch. */
export interface HundredRoutingGame {
  kind: GameKind;
  siblingRoomPayload?(table: RoomState): unknown;
  multiRoomSnapshot?(table: RoomState, session: PlayerSession): unknown;
  enterSnapshot?(table: RoomState, session: PlayerSession): unknown;
  placeBet?(context: GameContext<RoomState>, body: unknown, responseId: number): unknown;
  multiBet?(context: GameContext<RoomState>, body: unknown): unknown;
  onMessage?(context: GameContext<RoomState>, messageId: number, body: unknown): unknown;
}
export interface HundredRoutingRuntime {
  configs: RoomConfig[];
  registry: {
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): HundredSubscriptionTable | null;
  };
}
export interface HundredRoutingContext {
  runtime: GameRuntime;
  SEND: typeof import("../../messages").SEND;
  PUSH: typeof import("../../messages").PUSH;
  gameOf(roomType: unknown, table?: object): HundredRoutingGame | null | undefined;
  refreshSlotRelease?(): Promise<void>;
  subscriptions: ReturnType<typeof import("./subscriptions").createHundredSubscriptions>;
  hundredOwner(agentId: number | undefined): unknown | PromiseLike<unknown>;
  assertHundredAgentOwner: typeof import("../../../../shared/game-server-routing").assertHundredAgentOwner;
  registeredHundredGame(session: HundredRoutingSession): boolean;
  hundredTable(session: HundredRoutingSession, body: HundredRoutingPayload): RoomState | null;
  ctxOf(
    socket: MessageSocket,
    session: HundredRoutingSession,
    table: RoomState,
    body?: unknown,
  ): GameContext<RoomState>;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  sendWalletPoint(socket: MessageSocket, session: HundredRoutingSession): unknown;
  processRoomMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}

export interface HundredSubscriptionEntry {
  gameId: string;
  roomId: number;
  contexts: Set<number>;
  lastContext?: number;
}
export interface HundredSubscriptionSession {
  userId?: number;
  agentId?: number;
  hundredInRoom?: boolean;
  hundredGameId?: string;
  hundredRoomId?: number;
  hundredRoomIds?: Set<number>;
  hundredSubscriptions?: Map<number, HundredSubscriptionEntry>;
}
export interface HundredSubscriptionTable extends Pick<
  GameTable,
  "roomId" | "roomType" | "gameId" | "kind"
> {
  agentId?: number;
  people?: number;
  visitors?: Set<number>;
  playMode?: number;
  roomIndex?: number;
  cfg?: RoomConfig;
}
export interface HundredConfiguredGame {
  id: string;
  kind: GameKind;
  roomTypes: readonly number[];
  createTable(roomId: number, roomType: number, row: RoomConfig): RoomState;
}
export interface HundredSubscriptionGame extends HundredConfiguredGame {
  multiRoomSnapshot?: unknown;
  enter(table: RoomState, session: PlayerSession): unknown;
  onLeave(ctx: {
    runtime: GameRuntime;
    table: RoomState;
    session: PlayerSession;
    io: GameContext["io"];
  }): unknown;
}
export interface HundredSubscriptionRuntime {
  configs?: RoomConfig[];
  registry: {
    tables: ReadonlyMap<string, HundredSubscriptionTable>;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): HundredSubscriptionTable | null;
    listAgentGameRooms(agentId: number | undefined, gameId: string): HundredSubscriptionTable[];
    setTable(
      roomId: number,
      table: HundredSubscriptionTable,
      agentId?: number,
      gameId?: string,
    ): unknown;
  };
}
export interface HundredRoomRequest {
  roomType?: unknown;
  roomIds?: unknown;
}
export interface HundredSubscriptionRequest extends HundredRoomRequest {
  customData?: unknown;
  mulRoomTypeList?: HundredRoomRequest[];
}
export type HundredSubscriptionGameLookup = (
  roomType: number,
  table?: object,
) => HundredSubscriptionGame | null | undefined;
export type HundredSubscriptionIO = (table: RoomState) => GameContext["io"];
export type HundredConfigCheck = (row: RoomConfig) => unknown;

export interface HundredLobbyTable {
  roomId: number;
  roomType: number;
  playMode?: number;
  phaseEndsAt?: unknown;
  cfg: RoomConfig;
}
export interface HundredLobbyInfo extends Record<string, unknown> {
  roomId: number;
  roomType: number;
  playMode?: number;
  ways?: Record<number, unknown> | null;
}
export interface HundredLobbyConfig {
  defaultPlayMode: number;
  initialWays?(): Record<number, unknown>;
}
/** Concrete game/config pairs stay in their original dispatcher. */
export interface HundredLobbyGame {
  id: string;
  kind: GameKind;
  config: object;
  enterSnapshot?(table: RoomState, session: PlayerSession): unknown;
  lobbyPreview?(row: RoomConfig): Record<string, unknown>;
  lobbyWays?(ways: Record<number, unknown>): Record<number, unknown>;
  lobbyVipTableData?(table: RoomState): HundredLobbyCard["vipTableData"];
}
export type HundredLobbyGameOf = (roomType: number, table?: RoomState) => HundredLobbyGame | null | undefined;
export interface HundredLobbyRuntime {
  configs?: RoomConfig[];
  registry: {
    tables?: Map<string, RoomState>;
    getTable(roomId: number, agentId: number, gameId: string): RoomState | null;
  };
}
export interface HundredLobbySelection {
  gameType?: unknown;
  roomType?: unknown;
}
export interface HundredLobbyCard {
  gameRoomConfigId: number;
  roomType: number;
  roomIndex: number;
  roomId: number;
  gameStatus: number;
  gameStatusStartTime: number;
  gameStatusDuration: number;
  serverNow: number;
  extendInfo: string;
  vipTableData?: { bg: unknown; dealer: unknown; hostUid?: unknown };
}

export type HundredHistoryBetDetail = CardShoeHistoryDetail["betDetailTableMap"][number];
export interface HundredHistoryExtra {
  bankerInningData?: CardShoeHistoryDetail["bankerInningData"];
}
export interface HundredHistoryPublicResult extends Record<string, unknown> {
  showdownPokers?: unknown;
  showdownTypes?: unknown;
  winAreaIds?: number[];
}
export interface HundredHistoryPayment {
  areaWinningScores: Record<number, number>;
  betOdds?: Record<number, number>;
}
export interface HundredHistoryRow {
  inning: number;
  createdAt: number;
  viewers: number[];
  result: HundredHistoryPublicResult;
  personal: Record<number, Record<number, HundredHistoryBetDetail>>;
  extras: Record<number, HundredHistoryExtra>;
}
export interface HundredHistoryTable {
  roomId: number;
  inning: number;
  playerBets: Map<number, HundredBet[]>;
  hundredHistory?: HundredHistoryRow[];
  hand?: { betReserveFactor?: number; areaOdds?: Readonly<Record<number, number>> } | null;
  rules?: { betAreaOdds: Readonly<Record<number, number>> };
}
export interface HundredHistoryResult extends CardPayoutResult {
  showdownTypes?: unknown;
  p?: number;
  b?: number;
}
/** Loaded only through the original dev branch. Production never imports the
 * cache module; tests compare this caller contract with its real exports. */
export interface DevelopmentHundredHistoryExports {
  record(
    table: HundredHistoryTable,
    publicResult: HundredHistoryPublicResult,
    viewers: ReadonlyMap<number, unknown>,
    settlements: ReadonlyMap<number, HundredHistoryPayment>,
    extras?: ReadonlyMap<number, HundredHistoryExtra>,
  ): void;
  list(table: HundredHistoryTable, uid: unknown): { gameRoomId: number; list: number[] };
  detail(table: HundredHistoryTable, uid: unknown, inning: number): CardShoeHistoryDetail | null;
}
