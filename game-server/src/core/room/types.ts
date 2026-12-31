import type { SeatDisplayMember, UserInfo } from "./member";
import type { WalletSession } from "../../wallet/types";
import type {
  GameTable,
  GameKind,
  RoomConfig,
  ServiceConfig,
  GameRuntime,
  Logger,
  GameServerNode,
  RoomState,
  PlayerNote,
} from "../../../../shared/types";
import type {
  PartialSeatPayout,
  RoundSeatPayout,
  SeatGameSettings,
  SeatTickTable,
} from "../seat/types";
import type { GameTableSeed, TableIO } from "../game-types";
import type { HundredSubscriptionSession } from "../hundred/types";
import type { FinanceRouteIndex } from "../../../../shared/rpc/game-routes";
import type { PanelSession, PanelServiceTable } from "../history/player-panel-types";
import type { StoredFairProof, FairPersistence } from "../fair/types";
import type { CatalogSeatGame, CatalogGame } from "../../games/catalog-types";
import type { DepartureSession, DepartureGame, DepartureTable, ControlSocket } from "../../types";
import type { GameReleaseRounds } from "../../game-release";

export interface RoomPerson extends SeatDisplayMember {
  departureSession?: WalletSession;
  bot?: boolean;
  pendingDeparture?: boolean;
  openingPoint?: number;
  hole?: readonly unknown[];
}
export interface RoomClosingSession extends WalletSession {
  inRoom?: boolean;
  roomClosing?: boolean;
}
export interface RoomClosurePayout {
  uid: number;
  amount: number;
  credited: boolean;
  persisted: boolean;
  session?: WalletSession;
}
export interface RoomClosure {
  closedAt: number;
  payouts: Map<number, RoomClosurePayout>;
  sessions?: [object, RoomClosingSession][];
}
export interface GameplayClock {
  deadline?: number;
  botActAt?: number;
}
export interface RobotClock {
  seatedAt?: number;
  waitingAt?: number;
  canSitAt?: number;
  carryAt?: number;
}
export interface RoomLifecycle {
  kind?: string;
  roomType?: number;
  roomId?: number;
  agentId?: number;
  gameId?: string;
  playMode?: number;
  cfg?: { game_room_config_id?: number; play_mode?: number };
  createdAt?: number;
  expiresAt?: number;
  closing?: boolean;
  retired?: boolean;
  phase?: string;
  startAt?: number;
  currentInning?: number;
  hand?: GameplayClock | null;
  members?: RoomPerson[];
  observers?: RoomPerson[];
  roomFeatures?: { startedAt?: number; totalHands?: number };
  humanPresenceSeen?: boolean;
  emptySinceHands?: number;
  suspendedAt?: number;
  robotTraffic?: { nextCheckAt?: number; profiles: ReadonlyMap<unknown, RobotClock> };
  closure?: RoomClosure;
}
export interface RoomPlayerStats {
  uid: number;
  totalPoint: number;
  carryOutPoint: number;
  totalHands: number;
  winHands: number;
  voluntaryHands?: number;
  voluntaryKnownHands?: number;
  totalStream: number;
  winLostScore: number;
  userInfo?: UserInfo;
  userName?: string;
  userIcon?: string;
}
export interface RoomStats {
  lastParticipants?: ReadonlySet<number>;
  players: Map<number, RoomPlayerStats>;
  startedAt: number;
  totalHands: number;
  totalStream: number;
  totalPot: number;
  settledInning: number;
  maxPot?: number;
  totalInsurance?: number;
  insuranceProfit?: number;
}
export interface RoomStatsHand extends GameplayClock {
  statsPlayers?: RoomPerson[];
  pot?: number;
  replayActions?: readonly {
    uid?: number;
    operationType?: number;
    gameState?: number;
    bet?: number;
  }[];
}
export interface RoomResult {
  uid?: number;
  score?: number;
  xiaZhuData?: number;
  tax?: number;
  take?: number;
  insuranceBet?: number;
  insuranceProfit?: number;
}
export interface RoomStatsTable extends RoomLifecycle {
  taxCollected?: number;
  roomFeatures?: RoomStats;
  hand?: RoomStatsHand | null;
  currentActivePoint?: number;
  roomRules?: { taxType?: number; taxPercent?: number };
  config?: { id?: string; taxType?: number; taxPercent?: number };
  beginSeatFinance?(hand: RoomStatsHand, players: readonly RoomPerson[]): void;
  finishSeatFinance?(
    hand: RoomStatsHand | null | undefined,
    results: readonly RoomResult[],
    publicResult?: unknown,
  ): void;
  recordUserCenter?(results: readonly RoomResult[], options: { publicResult?: unknown }): void;
}
export interface RoomFeatureContext {
  table: RoomStatsTable;
  io: { broadcast(messageId: number, payload?: unknown): void };
}
export interface RoomFeatureRequestContext {
  table: RoomStatsTable;
  send(messageId: number, payload?: unknown): void;
}
export interface SeatRobotProfile extends RobotClock {
  session: WalletSession;
  wasSeated: boolean;
}
export interface SeatRobotTraffic {
  nextCheckAt: number;
  nextUid: number;
  profiles: Map<number, SeatRobotProfile>;
}
/** Shared initialization guarantees without an arbitrary game-state index. */
export interface SeatCreationState extends GameTableSeed {
  taxCollected?: number;
  createdAt: number;
  expiresAt: number;
  currentInning: number;
  roomState: number;
  phase: string;
  observers: RoomPerson[];
  startAt: number;
  dealerPos: number;
  carryMin: number;
  roomFeatures?: RoomStats;
  robotTraffic?: SeatTickTable["robotTraffic"];
  botTarget?: number;
  emptySinceHands?: number;
  suspendedAt?: number;
  partialCarryOut?: PartialSeatPayout;
  partialCarryOutTask?: Promise<void>;
  roundAdmission?: { inning: number; payouts: RoundSeatPayout[] };
  admissionTask?: Promise<void>;
  admissionCheckedInning?: number;
}
/** The base class still supports legacy game extensions. Named room ledgers
 * are typed here; per-game state is migrated in its concrete engine. */
export interface SeatRuntimeTable extends GameTable {
  createdAt: number;
  expiresAt: number;
  roomFeatures?: RoomStats;
  robotTraffic?: SeatRobotTraffic;
  botTarget?: number;
  emptySinceHands?: number;
  suspendedAt?: number;
  partialCarryOut?: PartialSeatPayout;
  partialCarryOutTask?: Promise<void>;
  roundAdmission?: { inning: number; payouts: RoundSeatPayout[] };
  admissionTask?: Promise<void>;
  admissionCheckedInning?: number;
}

export interface PoolTable extends RoomLifecycle {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
  cfg: RoomConfig;
  standby?: boolean;
}
export interface PoolTemplate {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: unknown;
  playMode?: number;
  cfg: RoomConfig;
}
export type PoolGame = {
  id: string;
  maxPeople?(table: RoomLifecycle): number;
  extraTableFields?(cfg: RoomConfig): { playMode?: unknown };
  createTable(roomId: number, roomType: number, cfg: RoomConfig): PoolTable;
} & (
  | { kind: "hundred"; matchesRoomMode(configured: unknown, requested: unknown): boolean }
  | { kind: Exclude<GameKind, "hundred"> }
);
export type PoolGameLookup = (
  roomType: number | undefined,
  table?: object,
) => PoolGame | null | undefined;
export interface PoolRange {
  start: number;
  end: number;
}
export interface PoolState {
  nextIndexes: Map<string, number>;
  partition: string | null;
  ranges?: Map<string, PoolRange>;
  reservations?: Map<string, Promise<void>>;
}
export interface PoolRegistry {
  tables: Map<string, PoolTable>;
  roomPoolState?: PoolState;
  getTable(roomId: unknown, agentId?: unknown, gameId?: string): PoolTable | null;
  setTable(roomId: number, table: PoolTable, agentId?: unknown, gameId?: string): unknown;
  listAgentGameRooms(agentId: unknown, gameId?: string): PoolTable[];
}
export interface PoolRedis {
  incrby?(key: string, amount: number): Promise<unknown>;
  eval?(script: string, keyCount: number, ...args: (string | number)[]): Promise<unknown>;
}
export interface PoolRuntime {
  registry: PoolRegistry;
  config?: Pick<
    ServiceConfig,
    | "game_server_directory"
    | "game_server_instance_slot"
    | "game_server_instance_count"
    | "game_server_legacy_index_count"
  >;
  bus?: { redis?: PoolRedis };
  rpc?: { bus?: { redis?: PoolRedis } };
  gameServerDraining?: unknown;
  log?: { error?(...values: unknown[]): void };
}
export interface PoolRoomSummary {
  roomId: number;
  roomType: number;
  gameRoomConfigId: number;
  roomIndex: number;
  playMode: number;
  totalPeople: number;
  /** Non-bot seated members; used when mode=on keeps one human per independent table. */
  humanPeople: number;
  maxPeople: number;
  gameId: string;
  createdAt?: number;
  expiresAt?: number;
  leftTime: number;
}

export interface PoolAllocateOptions {
  userId?: unknown;
}

export interface RoomAccessRequest {
  roomType?: unknown;
  roomId?: unknown;
  playMode?: unknown;
}
export type RoomAccessSession = Pick<
  HundredSubscriptionSession,
  "agentId" | "hundredRoomId" | "hundredGameId"
>;
export interface RoomAccessRuntime {
  env?: string;
  config?: ServiceConfig;
  configs: RoomConfig[];
  findConfig(
    configs: RoomConfig[],
    roomId: number,
    roomType: number | undefined,
  ): RoomConfig | null;
  registry: {
    tables: ReadonlyMap<string, PoolTable>;
    getTable(roomId: number | undefined, agentId?: number, gameId?: string): PoolTable | null;
    setTable(roomId: number, table: PoolTable, agentId?: number, gameId?: string): unknown;
  };
}
export interface RoomAccessContext {
  runtime: GameRuntime;
  gameOf: PoolGameLookup;
  pool: Pick<ReturnType<typeof import("./pool").createRoomPool>, "track" | "wasAllocated">;
  financeRoutes: FinanceRouteIndex | null | undefined;
  gameServerForRoom: typeof import("../../../../shared/game-server-routing").gameServerForRoom;
  gameServerSlot: typeof import("../../../../shared/game-server-routing").gameServerSlot;
  assertHundredAgentOwner: typeof import("../../../../shared/game-server-routing").assertHundredAgentOwner;
  canonicalHundredRoom: typeof import("../../../../shared/game-server-routing").canonicalHundredRoom;
  canonicalHundredRows: typeof import("../../../../shared/game-server-routing").canonicalHundredRows;
  resolveRoomGameRoute: typeof import("../../../../shared/rpc/game-routes").resolveRoomGameRoute;
}

/** Fields remain untrusted until the original branch checks/converts them. */
export interface RoomQueryRequest {
  userId?: unknown;
  token?: unknown;
  action?: unknown;
  includeCandidates?: boolean;
  request?: unknown;
  roomId?: unknown;
  inningNum?: unknown;
  targetUid?: unknown;
  pageNum?: unknown;
  pageSize?: unknown;
  gameRoomId?: unknown;
  currentInning?: unknown;
  roomType?: unknown;
  gameType?: unknown;
  kind?: unknown;
  page?: unknown;
  size?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  inning?: unknown;
  sortDesc?: unknown;
  gameRoomConfigId?: unknown;
  roomIndex?: unknown;
}
export interface RoomQuerySocket {
  readyState: number;
  send(frame: string): unknown;
}
export interface RoomQueryResponse {
  code: unknown;
  data?: unknown;
  error?: unknown;
}
export interface RoomQueryError {
  status?: unknown;
  code?: unknown;
  message?: unknown;
}
export interface RoomQueryProfile {
  agentId?: unknown;
  currency?: { symbol?: string };
  currencyType?: string;
}
export interface RoomQuerySession extends PanelSession, HundredSubscriptionSession {
  loginRole?: "primary" | "hundred";
}
export interface RoomQueryTable extends PanelServiceTable {
  mtt?: { id?: number; finished?: boolean; closed?: boolean; fault?: unknown };
  kind?: GameKind;
  retired?: boolean;
  expiresAt?: number;
  roundAdmission?: unknown;
  hand?: (NonNullable<PanelServiceTable["hand"]> & { settled?: boolean }) | null;
  closing?: boolean;
  hundredHistory?: ReadonlyArray<{ inning: number; viewers: readonly number[] }>;
}
export interface RoomQueryGateway {
  validateToken?(token: unknown, userId: number): unknown | PromiseLike<unknown>;
  getLoginData(userId: number): Promise<RoomQueryProfile>;
  fairProof(
    action: "read",
    query: { agentId: number; userId: number; roomId: number; inning: number; roomType: number },
  ): Promise<StoredFairProof | null>;
}
export interface RoomQueryRuntime {
  env?: string;
  config?: ServiceConfig;
  configs?: RoomConfig[];
  gameServerDraining?: unknown;
  gateway?: RoomQueryGateway;
  rpc?: { gateway?: RoomQueryGateway };
  registry: {
    sessions: ReadonlyMap<unknown, RoomQuerySession>;
    getTable(roomId: number, agentId: number, gameId: string | undefined): RoomQueryTable | null;
    listAgentGameRooms(agentId: number): RoomQueryTable[];
  };
  wallet: {
    load(account: {
      userId: number;
      agentId: number;
      wallet: number;
    }): unknown | PromiseLike<unknown>;
  };
  log: { error(...values: unknown[]): void };
}
export interface RoomQueryContext extends Pick<
  RoomAccessContext,
  "financeRoutes" | "gameServerSlot" | "assertHundredAgentOwner" | "resolveRoomGameRoute"
> {
  runtime: GameRuntime;
  gameOf(
    type: number | undefined,
  ):
    | Pick<CatalogSeatGame, "id" | "kind" | "seatFundingMode">
    | { id: string; kind: "hundred" | "slots" }
    | null
    | undefined;
  pool: Pick<
    ReturnType<typeof import("./pool").createRoomPool>,
    "list" | "allocate" | "prepareIndices"
  >;
  hundredOwner: (agentId: number, fresh?: boolean) => Promise<GameServerNode>;
  publicGameServerDomain: typeof import("../../../../shared/game-server-routing").publicGameServerDomain;
  smartBet: Pick<ReturnType<typeof import("../hundred/smart-bet").createSmartBet>, "command">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("../history/player-panel").createPlayerPanel>>,
    "profile" | "records"
  >;
  fair: Pick<typeof import("../fair/fair-code"), "fairCodeDetail" | "restoreFairProof">;
  cashWallet: Pick<ReturnType<typeof import("../../wallet/index").walletOf>, "refreshCarry">;
  userCenter: Pick<ReturnType<typeof import("../history/user-center").installUserCenter>, "query">;
}

export interface RoomTransportSocket {
  readyState: number;
  send(frame: Buffer): unknown;
  close?(code?: number, reason?: string): unknown;
}
export interface RoomTransportSession extends HundredSubscriptionSession {
  roomId?: number;
  gameId?: string;
  roomHydrating?: boolean;
  authenticated?: boolean;
  superseded?: boolean;
  inRoom?: boolean;
  openHundredGame?: unknown;
  wallet?: number;
  ws?: RoomTransportSocket;
  playerPanelNotes?: ReadonlyMap<number, PlayerNote>;
}
export interface RoomTransportTable {
  roomId?: number;
  roomType?: number;
  gameId?: string;
  kind?: GameKind;
  agentId?: number;
  config?: Pick<SeatGameSettings, "privateSeatMessages" | "hundredOverlayByRoomType">;
  members?: { uid?: unknown }[];
  fairPersistence?: FairPersistence;
}
export interface RoomTransportRuntime {
  env?: string;
  log?: Logger;
  configs: { state?: unknown; room_type?: unknown }[];
  registry: {
    sessions: Map<RoomTransportSocket, RoomTransportSession>;
    session(socket: RoomTransportSocket): RoomTransportSession | null;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): RoomTransportTable | null;
  };
  wallet: { deliver?(work: () => void): unknown };
  gateway?: { fairProof(action: "write", body: { record: StoredFairProof }): unknown };
  rpc?: { gateway?: { fairProof(action: "write", body: { record: StoredFairProof }): unknown } };
}
export interface RoomTransportContext {
  runtime: RoomTransportRuntime;
  PUSH: typeof import("../../messages").PUSH;
  codec: Pick<typeof import("../../codec"), "encodeFrame">;
  seatView: Pick<typeof import("../seat/view"), "projectSeatMessage" | "needsSeatViewRefresh">;
  fair: {
    deliverAfterFairProof(
      table: RoomTransportTable | null,
      ws: RoomTransportSocket,
      frame: Buffer,
      send: () => void,
    ): void;
  };
  hundredContexts(session: RoomTransportSession, table: RoomTransportTable): number[];
  projectPlayerNotes: typeof import("../../../../shared/player-panel").projectPlayerNotes;
}

export interface TickTable extends RoomLifecycle, DepartureTable {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: DepartureTable["kind"];
  mtt?: { fault?: unknown };
  smartTasks?: ReadonlyMap<unknown, unknown>;
  fairPersistence?: { pending: ReadonlyMap<unknown, unknown> };
}
export type TickSession = DepartureSession;
export type TickResult = Promise<PromiseSettledResult<unknown>[]>;
export type TickGame = DepartureGame & Pick<CatalogGame, "tick">;
export interface TickRuntime {
  env?: string;
  gameServerDraining?: unknown;
  sessionRenewTask?: Promise<unknown>;
  cashTickTask?: TickResult;
  bus?: { gameSessions?: unknown };
  userCenterState?: { outgoing: { size: number }; roomOutgoing?: { size: number } };
  registry: {
    sessions: Map<ControlSocket, TickSession>;
    tables: Map<string, TickTable>;
    getTable(roomId: number, agentId?: number, gameId?: string): TickTable | null;
    removeTable(roomId: number, agentId?: number, gameId?: string): unknown;
    drop(socket: ControlSocket): unknown;
  };
  wallet: {
    authoritative?: boolean;
    managed(): boolean;
    run<T>(action: () => T, runtime: GameRuntime): Promise<Awaited<T>>;
  };
  log: { error(...values: unknown[]): void };
}
export interface RoomTickContext {
  runtime: GameRuntime;
  tournament: Pick<
    Awaited<ReturnType<typeof import("../tournament/control").createTournamentControl>>,
    "tick"
  >;
  userCenter: Pick<ReturnType<typeof import("../history/user-center").installUserCenter>, "flush">;
  smartBet: Pick<
    ReturnType<typeof import("../hundred/smart-bet").createSmartBet>,
    "flush" | "tick"
  >;
  sessions: Pick<
    ReturnType<typeof import("../../session-control").createSessionControl>,
    "renewAll"
  >;
  leaveTaskStatus: WeakMap<Promise<unknown>, { settled: boolean }>;
  finishPendingLeave(session: TickSession): Promise<unknown>;
  leaveTable(
    socket: ControlSocket,
    session: TickSession,
    table: DepartureTable,
    game: DepartureGame | null | undefined,
  ): Promise<unknown>;
  gameOf(roomType: number, table?: object): TickGame | null | undefined;
  gameReleases?: GameReleaseRounds;
  tableIo(table: RoomState): TableIO;
  lifecycle: Pick<typeof import("./lifecycle"), "isExpired">;
  fair: Pick<typeof import("../fair/fair-code"), "flushFairProof">;
  cashWallet: Pick<ReturnType<typeof import("../../wallet/index").walletOf>, "guardCashTable">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("../history/player-panel").createPlayerPanel>>,
    "syncRoomBots"
  >;
  expireRoom(table: RoomState): Promise<unknown>;
  pool: Pick<ReturnType<typeof import("./pool").createRoomPool>, "expand">;
  logGameServerFault: typeof import("../../../../shared/game-server-routing").logGameServerFault;
}

export interface ExpirySession extends RoomClosingSession {
  roomId?: number;
  gameId?: string;
}
export interface ExpiryPayout extends RoomClosurePayout {
  session?: ExpirySession;
}
export interface ExpiryClosure extends RoomClosure {
  payouts: Map<number, ExpiryPayout>;
  sessions?: [ControlSocket, ExpirySession][];
}
export interface ExpiryTable extends RoomStatsTable {
  roomId: number;
  gameId: string;
  members: RoomPerson[];
  closure?: ExpiryClosure;
  closureTask?: Promise<void>;
  history?: unknown[];
  playerPanelHands?: Map<unknown, unknown>;
  playerPanelBots?: Map<unknown, unknown>;
  fairCodes?: Map<unknown, unknown>;
  robotTraffic?: { nextCheckAt: number; profiles: Map<unknown, RobotClock> };
}
export interface ExpiryRuntime {
  registry: {
    sessions: Map<ControlSocket, ExpirySession>;
    getTable(roomId: number, agentId?: number, gameId?: string): unknown;
    removeTable(roomId: number, agentId?: number, gameId?: string): unknown;
  };
  wallet: {
    load(session: ExpirySession): unknown;
    credit?(session: ExpirySession, amount: number, meta: { operation: ExpiryPayout }): unknown;
    persist(session: ExpirySession): unknown;
  };
}
export interface RoomExpiryContext {
  runtime: ExpiryRuntime;
  lifecycle: Pick<typeof import("./lifecycle"), "prepareClosure">;
  features: Pick<typeof import("./features"), "recordCarryOut">;
  sessions: { updateRoom(session: ExpirySession, table: ExpiryTable): unknown };
  cashWallet: Pick<import("../../wallet/types").CarryMethods, "releaseCarry">;
  hasCarry: typeof import("../../wallet/index").hasCarry;
  PUSH: Pick<typeof import("../../messages").PUSH, "ROOM_DISSMISS">;
  pushPoint(socket: ControlSocket, session: ExpirySession): unknown;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  logGameServerFault(
    runtime: ExpiryRuntime,
    error: unknown,
    options: { event: string; table: ExpiryTable },
  ): unknown;
}
