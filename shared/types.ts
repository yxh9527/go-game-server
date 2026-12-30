import type { ModuleType } from "./rpc/index";
import type { UserInfo } from "../game-server/src/core/room/member";
import type { Request } from "express";
import type { WireObject, WireValue } from "./wire-value";
import type { GatewayRpcProd } from "./rpc/implementations/prod/gatewayRpcProd";
import type { CommonRpcProd } from "./rpc/implementations/prod/commonRpcProd";
import type { LobbyRpcProd } from "./rpc/implementations/prod/lobbyRpcProd";
import type { BusRpcProd } from "./rpc/implementations/prod/busRpcProd";
import type {
  WalletBalanceResult,
  FinanceMethod,
  FinanceRequest,
  FinanceResponse,
} from "../game-server/src/wallet/types";
import type {
  ScratchDecisionRequest,
  ScratchDecisionResponse,
} from "../game-server/src/core/scratch/control-plan";
import type { Metadata } from "@grpc/grpc-js";
import type { FinanceGameRoute } from "./rpc/game-routes";
import type { EventEmitter } from "node:events";

// 基础类型、服务与房间

/** Values accepted at JSON/gRPC/browser boundaries. Validate before use. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type GameKind = "normal" | "hundred" | "slots";
export type Environment = "dev" | "prod";
export type Score = number;
export type UserId = number;
export type AgentId = number;

/** Extension fields belong to individual game adapters or hot module owners. */
export type ExtensionFields = Record<string | symbol, any>;

export interface GameServerNode {
  id: string;
  slot: number;
  address: string;
  public_ws_url?: string;
  public_hundred_ws_url?: string;
  internal_address?: string;
  online?: boolean;
  ready?: boolean;
  draining?: boolean;
  tables?: number;
  normalTables?: number;
  hundredRooms?: number;
  matches?: number;
  connections?: number;
  pid?: number;
  uptime?: number;
  updatedAt?: number;
}
export interface PublicEndpoints {
  hall_url?: string;
  client_url?: string;
  game_ws_url?: string;
  hundred_ws_url?: string;
  /** 电子游戏 API 公开入口；不填时使用页面同源。 */
  slots_api_url?: string;
}
export interface RedisSettings {
  host: string[];
  user?: string;
  pwd?: string;
}
export interface RedisCommands {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...options: (string | number)[]): Promise<string | null>;
  eval(script: string, keyCount: number, ...arguments_: (string | number)[]): Promise<unknown>;
  hgetall?(key: string): Promise<Record<string, string>>;
  incr?(key: string): Promise<number>;
}
export interface ServiceConfig extends Record<string, unknown> {
  env?: Environment;
  server_ip?: string;
  server_port?: number;
  registry_addr?: string;
  registry_port?: number;
  game_ws_port?: number;
  /** 仅开发环境代替 nginx 的同源代理目标。 */
  slots_server?: string;
  data_center_service?: string;
  data_center_token?: string;
  data_center_timeout_ms?: unknown;
  lottery?: string | LotteryEndpointConfig;
  lottery_service?: string;
  lottery_timeout_ms?: unknown;
  log?: string;
  game_server?: string;
  hundred_server?: string;
  game_http_server?: string;
  match_server?: string;
  game_servers?: readonly GameServerNode[];
  game_server_directory?: boolean;
  game_server_instance_id?: string;
  game_server_instance_slot?: number;
  game_server_instance_count?: number;
  game_server_legacy_index_count?: number;
  game_server_public_ws_url?: string;
  match_control_secret?: string;
  admin_token?: unknown;
  admin_agents?: unknown;
  tournament_scheduler?: unknown;
  distributed_tournaments?: unknown;
  tournament_cleanup_delay_ms?: unknown;
  room_population?: unknown;
  public?: PublicEndpoints;
  redis?: RedisSettings;
  wallet?: { mode: "online" | "local"; local_balance?: Score };
  finance?: {
    provider: "lottery";
    room_types: number[];
    banker_net?: boolean;
    banker_net_room_types?: number[];
  };
}
export interface RoomConfig extends Record<string, unknown> {
  game_number?: number;
  game_room_config_id?: number;
  room_type?: number;
  game_type?: number;
  room_index?: number;
  play_mode?: number;
  state?: number;
  sort_index?: number;
  small_blind?: Score;
  big_blind?: Score;
  carry_min?: Score;
  payload?: string | Record<string, unknown>;
}
export interface RoomMember {
  uid: UserId;
  disconnected?: boolean;
  pos?: number;
  point?: Score;
  bot?: boolean;
  name?: unknown;
  icon?: string | number;
  totalBet?: Score;
  state?: number;
  clubId?: number;
  streetBet?: Score;
  openingPoint?: Score;
  pendingDeparture?: boolean;
  standAfterRound?: boolean;
  departureSession?: PlayerSession;
  carryMode?: string;
  carryDeadline?: number;
  carryLeftTime?: number;
  lastOperation?: number;
  folded?: boolean;
  allIn?: boolean;
  dealer?: boolean;
  winLostScore?: Score;
  totalHands?: number;
  tuoGuanState?: boolean;
  tuoGuanLeftTime?: number;
  hole?: readonly number[];
}
export interface GameSession {
  userId: UserId;
  agentId?: AgentId;
  roomId?: number;
  roomType?: number;
  gameId?: string;
  wallet?: Score;
  currency?: string;
  authenticated?: boolean;
  inRoom?: boolean;
  superseded?: boolean;
  loginRole?: "primary" | "hundred";
  hundredRoomId?: number;
  hundredGameId?: string;
  hundredInRoom?: boolean;
  hundredRoomIds?: Set<number>;
  name?: unknown;
  icon?: unknown;
  clubId?: number;
  topAgentId?: number;
  bot?: boolean;
  hasJoined?: boolean;
  roomHydrating?: boolean;
  roomClosing?: boolean;
  openHundredGame?: unknown;
  loginId?: string;
  socketId?: string;
  loginIdentity?: string;
  loginAttempt?: number;
  loginGroup?: string | number;
  sessionGeneration?: number;
  roomJoinTask?: PromiseLike<unknown>;
  leaveTask?: Promise<unknown>;
  roomLeave?: import("../game-server/src/types").DepartureLedger;
  hundredSubscriptions?: Map<
    number,
    import("../game-server/src/core/hundred/types").HundredSubscriptionEntry
  >;
  seatView?: { key: string; offset: number };
  playerPanelNotes?: Map<number, PlayerNote>;
  carryAmount?: number;
  availableBalance?: number;
  accumulatedWin?: number;
  accumulatedWinByKind?: Record<string, number>;
  sgayHydrateUntil?: number;
  niuniuHydrateUntil?: number;
}
export interface GameDefinition extends Record<string, unknown> {
  id: string;
  kind: GameKind;
  roomTypes: number[];
  confRoomType?: string | number;
}
export interface GameTable {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
  agentId?: AgentId;
  cfg: RoomConfig;
  config: GameDefinition;
  members?: RoomMember[];
  observers?: RoomMember[];
  playMode?: number;
  inning?: number;
  currentInning?: number;
  phase?: string;
  phaseEndsAt?: number;
  createdAt?: number;
  expiresAt?: number;
  closing?: boolean;
  retired?: boolean;
  standby?: boolean;
  startAt?: number;
  closureTask?: Promise<void>;
  admissionTask?: Promise<void>;
  partialCarryOutTask?: Promise<void>;
  hundredCycleTask?: Promise<void> | null;
  fairCodes?: Map<number, import("../game-server/src/core/fair/types").FairProof>;
  fairPersistence?: import("../game-server/src/core/fair/types").FairPersistence;
  closure?: import("../game-server/src/core/room/types").RoomClosure;
  partialCarryOut?: import("../game-server/src/core/seat/types").PartialSeatPayout;
  roundAdmission?: {
    inning: number;
    payouts: import("../game-server/src/core/seat/types").RoundSeatPayout[];
  };
  roomFeatures?: import("../game-server/src/core/room/types").RoomStats;
  roomIndex?: number;
  gameRoomId?: number;
  gameServerId?: string;
  carryMin?: number;
  carryMax?: number;
  humanPresenceSeen?: boolean;
  emptySinceHands?: number;
  suspendedAt?: number;
  hand?: ExtensionFields | null;
}
export type RoomState = Partial<GameTable> & ExtensionFields;
export type PlayerSession = Partial<GameSession>;
export interface AccountIdentity {
  userId: UserId;
  agentId: AgentId;
  currency: string;
}
export type FinancePhase = "BETTING" | "RESERVED" | "SETTLED" | "VOIDED" | "EXPIRED";
export type FinanceAttemptState =
  | "pending"
  | "responded"
  | "failed"
  | "confirmation-failed"
  | "responded-after-confirmation"
  | "confirmation-required";
export interface FinanceOperation {
  method: string;
  requestId: string;
  roundId: string;
  at: number;
  state: FinanceAttemptState;
  attempts: number;
  uncertain?: boolean;
  code?: string | number;
  authoritativeState?: string;
}
export type RoundFinanceState = import("../game-server/src/wallet/types").RoundState;
export interface GameSocket {
  readyState: number;
  send(data: string | Buffer | ArrayBuffer): void;
  close?(code?: number, reason?: string): void;
}
export interface GameRegistry {
  tables: Map<string, RoomState>;
  sessions: Map<object, PlayerSession>;
  roomPoolState?: import("../game-server/src/core/room/types").PoolState;
  roomManager: Map<number, Map<string, Map<number, RoomState>>>;
  getTable(roomId: number, agentId?: number, gameId?: string): RoomState | null;
  setTable<T extends RoomState>(roomId: number, table: T, agentId?: number, gameId?: string): T;
  removeTable(roomId: number, agentId?: number, gameId?: string): RoomState | null;
  listAgentGameRooms(agentId: number, gameId?: string): RoomState[];
  findRoom(agentId: number, gameId: string, roomId: number): RoomState | null;
  listByRoomType(roomType: number): RoomState[];
  bind<T extends PlayerSession>(socket: object, session: T): T;
  session(socket: object): PlayerSession | null;
  drop(socket: object): PlayerSession | null;
}
export interface Logger {
  info?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error(...args: unknown[]): void;
}
export interface RpcGateway extends ExtensionFields {
  authenticate?(
    token: string,
    userId: number,
  ): Promise<{ success: boolean; userId?: number; message?: string }>;
  validateToken?(token: string, userId: number): Promise<boolean>;
  getLoginData?(userId: number): Promise<ExtensionFields>;
}
export interface RpcServices extends ExtensionFields {
  gateway?: RpcGateway;
  common?: ExtensionFields;
  lobby?: ExtensionFields;
  bus?: ExtensionFields;
}
export interface GameRuntime extends ExtensionFields {
  env?: Environment;
  config?: ServiceConfig;
  configs?: RoomConfig[];
  registry?: GameRegistry;
  rpc?: RpcServices;
  gateway?: RpcGateway;
  wallet?: ExtensionFields;
  bus?: ExtensionFields;
  log?: Logger;
  clock?: () => number;
}
export interface RoomPoolSelection extends Record<string, unknown> {
  roomId?: number;
  roomType?: number;
  gameRoomConfigId?: number;
  roomIndex?: number;
  reconnectRoomId?: number;
  gameServerId?: string;
}
export interface PlayerCredentials extends Record<string, unknown> {
  userId?: number | string;
  token?: string;
  userToken?: string;
}
export interface RuntimeError extends Error {
  status?: number;
  code?: string | number;
  reason?: string;
  uncertain?: boolean;
  gameTable?: GameTable;
}

// 房间路由

export interface DirectoryOptions {
  includeOffline?: boolean;
  includeDraining?: boolean;
}
export interface HandlerRoutingRuntime {
  config?: ServiceConfig;
  hundredAgentOwners?: Map<number, GameServerNode>;
  gameServerTopology?: string;
  gameServerNode?: Readonly<GameServerNode>;
  registry: {
    tables: ReadonlyMap<
      string,
      {
        kind?: "normal" | "hundred" | "slots";
        agentId?: number;
        roomType?: number;
        playMode?: number;
        cfg?: RoomConfig;
      }
    >;
  };
}
export interface StoredDirectoryNode extends GameServerNode {
  token: string;
}
export interface RoutingError {
  status?: unknown;
  name?: unknown;
  code?: unknown;
  message?: unknown;
  stack?: unknown;
  cause?: RoutingError;
}
export interface FaultFinance {
  roundId?: unknown;
  roundKey?: unknown;
  reservation?: { id?: unknown };
  reservationId?: unknown;
  phase?: unknown;
  status?: unknown;
  revision?: unknown;
  blocked?: unknown;
  lastOperation?: unknown;
}
export interface FaultRoom {
  agentId?: number;
  roomId?: number;
  gameId?: string;
  roomType?: number;
  phase?: string;
  currentInning?: number;
  createdAt?: unknown;
  expiresAt?: unknown;
  roundKey?: unknown;
  lotteryRound?: object;
  hand?: { id?: unknown; inning?: unknown; deadline?: unknown } | null;
  mtt?: { id?: unknown; fault?: { at: number; event: string; message: string } };
  members?: Pick<RoomMember, "uid" | "pos" | "point" | "bot" | "totalBet">[];
  observers?: { uid: number }[];
  roundFinance?: FaultFinance;
  finance?: FaultFinance;
  admissionTask?: unknown;
  roundAdmission?: unknown;
  partialCarryOut?: unknown;
  closureTask?: unknown;
}
export interface RoutingRuntime {
  config?: ServiceConfig;
  env?: string;
  bus?: { redis?: RedisCommands };
  rpc?: {
    bus?: { redis?: RedisCommands };
    common?: { [key: symbol]: { rounds?: ReadonlyMap<object, FaultFinance> } | undefined };
  };
  hundredAgentOwners?: ReadonlyMap<number, GameServerNode>;
  registry?: { tables?: ReadonlyMap<string, FaultRoom>; sessions?: ReadonlyMap<unknown, unknown> };
  log?: Logger;
}
export interface RoomRouteRequest {
  roomType?: unknown;
  room_type?: unknown;
  roomId?: unknown;
  room_id?: unknown;
  agentId?: unknown;
  gameId?: unknown;
}
export interface FaultOptions {
  event?: string;
  fatal?: boolean;
  table?: FaultRoom | null;
  session?: {
    agentId?: unknown;
    userId?: unknown;
    roomId?: unknown;
    currency?: unknown;
    loginRole?: unknown;
    token?: unknown;
    rawPayload?: unknown;
  } | null;
}

// 战绩、玩家面板与回放

export type HistoryKind =
  "battles" | "hands" | "round" | "room" | "funds" | "tickets" | "matches" | "match" | "replay";
/** Incoming filters may contain numeric strings; normalization owns validation. */
export interface HistoryInput {
  kind?: unknown;
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  page?: unknown;
  size?: unknown;
  roomType?: unknown;
  roomId?: unknown;
  roomInstanceId?: unknown;
  inning?: unknown;
  inningFrom?: unknown;
  inningTo?: unknown;
  sortDesc?: unknown;
  privateRoom?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  allInnings?: unknown;
}
export interface NormalizedHistoryQuery {
  kind: HistoryKind;
  userId: number;
  agentId: number;
  currency: string;
  page: number;
  size: number;
  roomType: number;
  roomId: number;
  roomInstanceId: string;
  inning: number;
  inningFrom: number;
  inningTo: number;
  sortDesc: boolean;
  privateRoom: boolean;
  startTime: number;
  endTime: number;
  allInnings?: true;
}
export type CanonicalHistoryQuery = Omit<NormalizedHistoryQuery, "startTime" | "endTime"> & {
  startTime?: number;
  endTime?: number;
  windowMs?: number;
  rollingEnd?: true;
};
export interface HistoryQueryOptions {
  relativeWindowMs?: unknown;
  rollingEnd?: boolean;
}
/** Only the selected container and an optional total are checked here.
 * Record contents, scores and extra provider metadata remain unknown. */
export interface HistoryEnvelope {
  records?: unknown;
  logs?: unknown;
  matches?: unknown;
  match?: unknown;
  total?: number | null;
  totalScore?: unknown;
  score?: unknown;
  paged?: unknown;
}
export type HistoryResultFor<K extends HistoryKind> = HistoryEnvelope &
  (K extends "funds" | "tickets"
    ? { logs: unknown[] }
    : K extends "matches"
      ? { matches: unknown[] }
      : K extends "match"
        ? { match: object | null }
        : { records: unknown[] });
export type HistoryResult = HistoryResultFor<HistoryKind>;
export interface HistoryQueryState {
  pending: Map<string, Promise<HistoryResult>>;
  owners?: Map<string, number>;
}
export interface HistoryRuntime {
  historyQueries?: HistoryQueryState;
  bus?: unknown;
  gateway?: unknown;
  rpc?: { bus?: unknown; gateway?: unknown };
}
export interface HistoryCache {
  getCache?(key: string): Promise<string | null | undefined>;
  setCache?(key: string, value: string, ttl: number): Promise<unknown>;
}
export interface HistoryGateway {
  getUserCenter?(query: NormalizedHistoryQuery): Promise<unknown>;
}

export interface PanelProfile {
  uid?: number;
  name?: unknown;
  icon?: unknown;
}
export interface PanelEnd {
  winUid?: unknown;
  last5Cards?: unknown;
  fanjiangCards?: unknown;
  addFanCard?: unknown;
  winHuTypes?: unknown;
  drawCardUid?: unknown;
  drawCard?: unknown;
  finalHuBranchMap?: unknown;
}
export interface PanelAction {
  uid?: number;
  operate?: number;
  operationType?: number;
  gameState?: number;
  bet?: number;
  currentBetScore?: number;
  isRaise?: boolean;
  replayOrder?: number;
}
export interface PanelStatisticsPlayer extends PanelResult {
  operateList?: PanelAction[];
}
export interface PanelStatisticsRecord {
  id?: unknown;
  agentId?: unknown;
  userId?: unknown;
  currency?: unknown;
  roomType?: unknown;
  roomId?: unknown;
  inning?: unknown;
  endedAt?: number;
  net: number;
  effectiveBet?: number;
  playMode?: number;
  replayOnly?: boolean;
  players?: unknown;
  events?: PanelAction[];
  commonCards?: unknown;
  detail?: {
    firstGameList?: unknown;
    personalPlayer?: unknown;
    commonCards?: unknown;
    nativeHistory?: NativeHistoryEvidence;
  };
}
export interface NativeFactEvidence {
  version?: unknown;
  playerId?: unknown;
  known?: unknown;
  manualBet?: unknown;
  doubled?: unknown;
  split?: unknown;
  insuranceBuy?: unknown;
  betOpportunity?: unknown;
  aboveMinimumBet?: unknown;
  manualGrab?: unknown;
  positiveGrab?: unknown;
  clientSubmitted?: unknown;
  extended?: unknown;
  clientDiscard?: unknown;
  serverDiscard?: unknown;
}
export interface NativeHistoryEvidence {
  row?: { currentInningNum?: unknown; gameRoomId?: unknown };
  events?: unknown;
  blackjackBehavior?: NativeFactEvidence;
  seatChoiceBehavior?: NativeFactEvidence;
  arrangementBehavior?: NativeFactEvidence;
  mahjongBehavior?: NativeFactEvidence;
}
export interface NativeRecordEvidence {
  roomType?: unknown;
  inning?: unknown;
  roomId?: unknown;
  detail?: { nativeHistory?: NativeHistoryEvidence };
}
export interface NativeActionEvidence {
  uid?: unknown;
  operationType?: unknown;
  operation?: unknown;
  gameState?: unknown;
  bet?: unknown;
  currentBetScore?: unknown;
  round?: unknown;
  banker?: unknown;
  actionType?: unknown;
  amount?: unknown;
}
export interface BehaviorPlayerEvidence {
  uid?: number;
  grab?: unknown;
  manualGrab?: unknown;
  bet?: unknown;
  manualBet?: unknown;
  aboveMinimumBet?: unknown;
  result?: unknown;
  clientSubmittedArrangement?: unknown;
  arrangementExtensions?: unknown;
  clientDiscard?: unknown;
  serverDiscard?: unknown;
  discardCount?: unknown;
}
export interface BehaviorHandEvidence {
  behaviorVersion?: unknown;
  settled?: unknown;
  bankerUid?: unknown;
  players?: BehaviorPlayerEvidence[];
}
export interface ZjhBehavior {
  known: boolean;
  voluntary: boolean;
  raised: boolean;
}
export interface BlackjackBehavior {
  known: boolean;
  manualBet: boolean;
  doubled: boolean;
  split: boolean;
  insuranceBuy: boolean;
}
export interface SeatBehavior {
  known: boolean;
  betOpportunity: boolean;
  manualBet: boolean;
  aboveMinimumBet: boolean;
  manualGrab: boolean;
  positiveGrab: boolean;
}
export interface ArrangementBehavior {
  known: boolean;
  clientSubmitted: boolean;
  extended: boolean;
}
export interface DiscardBehavior {
  known: boolean;
  clientDiscard: boolean;
  serverDiscard: boolean;
}
export type PanelMetric = number | "--";
export interface PanelBetRates {
  flip3BetRate: PanelMetric;
  flip3BetNum: PanelMetric;
  flip4BetRate: PanelMetric;
  flip4BetNum: PanelMetric;
  postFlop3BetRate?: PanelMetric;
  postFlop3BetNum?: PanelMetric;
}
export interface PanelBehaviorTotals {
  manualBetHands?: number;
  manualBetPercent?: number;
  doubleHands?: number;
  doublePercent?: number;
  splitHands?: number;
  splitPercent?: number;
  insuranceBuyHands?: number;
  insuranceBuyPercent?: number;
  betOpportunityHands?: number;
  aboveMinimumBetHands?: number;
  aboveMinimumBetPercent?: number;
  manualGrabHands?: number;
  manualGrabPercent?: number;
  positiveGrabHands?: number;
  positiveGrabPercent?: number;
  clientArrangementHands?: number;
  clientArrangementPercent?: number;
  serverArrangementHands?: number;
  serverArrangementPercent?: number;
  extendedArrangementHands?: number;
  extendedArrangementPercent?: number;
  clientDiscardHands?: number;
  clientDiscardPercent?: number;
  serverDiscardHands?: number;
  serverDiscardPercent?: number;
}
export interface PanelStatistics extends PanelBehaviorTotals {
  totalHands: PanelMetric;
  flipManualBetPercent: PanelMetric;
  joinPercent: PanelMetric;
  tableJoinPercent: PanelMetric;
  todayScore: number;
  oneWeekScore: number;
  oneWeekHands: number;
  netWinHands?: number;
  winPercent?: number;
  tableMateRateList: (PanelBetRates & { uid: number; nickName: unknown; rate: number })[];
  userFillingRate: PanelBetRates;
}
export interface PanelStatisticsOptions {
  targetId?: unknown;
  roomId?: unknown;
  roomType?: unknown;
  now?: number;
  complete?: boolean;
}
export interface PersistedPanelPlayer {
  uid: number;
  userName: unknown;
  userIcon: unknown;
  score: number;
  isWin: boolean;
  handPais: unknown[];
  showCards: unknown[];
  operateList?: PanelAction[];
}
export interface PersistedPanelRecord {
  id?: unknown;
  agentId?: unknown;
  userId?: unknown;
  currency?: unknown;
  roomType: number;
  roomId?: unknown;
  inning?: unknown;
  endedAt?: number;
  net: number;
  effectiveBet: number;
  playMode: number;
  players: PersistedPanelPlayer[];
  raised: boolean;
  voluntary: boolean;
  countersKnown: boolean;
  behaviorVersion?: 1 | 2 | 3 | 4 | 5;
  blackjackActions?: Omit<BlackjackBehavior, "known">;
  seatChoices?: Omit<SeatBehavior, "known">;
  arrangementChoices?: Omit<ArrangementBehavior, "known">;
  mahjongDiscards?: Omit<DiscardBehavior, "known">;
  commonCards?: unknown[];
  events?: PanelAction[];
}
export interface PlayerNote {
  remarkName?: string;
  remarkMessage?: string;
  mark?: number;
}
type NoteField<K, T> = K extends "remarkName" | "remarkMessage"
  ? string | undefined
  : K extends "mark"
    ? number | undefined
    : T;
type NoteInfo<T> = T extends object ? { [K in keyof T]: NoteField<K, T[K]> } & PlayerNote : T;
/** Preserve unrelated protocol fields, but widen names/notes which the
 * viewer's projection can replace. Recurse only through supported lists. */
export type NoteProjection<T> = T extends readonly unknown[]
  ? { [K in keyof T]: NoteProjection<T[K]> }
  : T extends object
    ? {
        [K in keyof T]: K extends "memberList" | "OBmemberList" | "obMemberList" | "userList"
          ? NoteProjection<T[K]>
          : K extends "userInfo"
            ? NoteInfo<T[K]>
            : K extends "userName"
              ? T[K] | string
              : NoteField<K, T[K]>;
      } & PlayerNote
    : T;
/** Protocol objects are traversed only at the existing public list fields. */
export interface NotePayload {
  uid?: unknown;
  userInfo?: { uid?: unknown; [key: string]: unknown };
  userName?: unknown;
  remarkName?: string;
  remarkMessage?: string;
  mark?: number;
  memberList?: unknown[];
  OBmemberList?: unknown[];
  obMemberList?: unknown[];
  userList?: unknown[];
  [key: string]: unknown;
}
export interface PanelResult {
  uid?: number;
  score?: number;
  isWin?: boolean;
  pos?: number;
  banker?: boolean;
  point?: number;
  xiaZhuData?: number;
  grabBankerPoint?: number;
  raiseMultiple?: number;
  multipleAnte?: number;
  cardTypeId?: number;
  niuType?: number;
  handCardListWithLaiZi?: unknown;
  evalResult?: unknown;
  handResults?: unknown;
  insuranceBet?: number;
  insuranceAmount?: number;
  insuranceProfit?: number;
  handCards?: unknown;
  groupCards?: unknown;
  huCard?: unknown;
  queType?: unknown;
  winLoseStatus?: unknown;
  finalHuInfo?: { huOperateCode?: number; huTypeList?: readonly unknown[] };
  userInfo?: PanelProfile;
  userName?: unknown;
  userIcon?: unknown;
  name?: unknown;
  icon?: unknown;
  showCards?: unknown;
  cards?: unknown;
  ownCards?: unknown;
  handPais?: unknown;
  cardList?: unknown;
  commonPoker?: unknown;
}
export interface PanelHandRecord {
  roomId?: number;
  roomType?: number;
  playMode?: number;
  inning?: number;
  endedAt?: number;
  players?: readonly PanelResult[];
  commonCards?: readonly unknown[];
  end?: PanelEnd;
  dealerResults?: readonly unknown[];
  detail?: { gameEndData?: unknown };
  userId?: number;
  net?: number;
  effectiveBet?: number;
}
export interface PokerPanelRow {
  gameRoomId?: number;
  currInning?: number;
  currentInningNum?: number;
  endTime?: number;
  innerEndTime?: number;
  roomType: number;
  playMode: number;
  ownScore?: number;
  ownCards: unknown[];
  winCards: unknown[];
  winScore: number;
  commonCards: unknown[];
  winName: unknown;
  firstGameList: {
    uid: number;
    userName: unknown;
    userIcon: unknown;
    score?: number;
    isWin: boolean;
    handPais: unknown[];
    showCards: unknown[];
  }[];
  effectiveBet: number;
}

/** Named fields are interpreted by this adapter; other game settlement fields
 * remain opaque and are copied using the existing stored schema. */
export interface NativeHistoryPlayer {
  uid?: number;
  pos?: number;
  posName?: number | string;
  score?: number;
  banker?: boolean;
  openingPoint?: number;
  userName?: unknown;
  name?: unknown;
  userIcon?: unknown;
  icon?: unknown;
  userInfo?: { name?: unknown; [field: string]: unknown };
  handPais?: number[];
  handCards?: number[];
  cardTypePokers?: number[];
  operateList?: NativeHistoryAction[];
  showCards?: unknown;
  insuranceAmount?: number;
  insuranceBet?: number;
  insuranceProfit?: number;
  handResults?: unknown;
  seeCardNo?: unknown;
  posType?: number;
  handCardListWithLaiZi?: unknown;
  flowerFan?: unknown;
  gangFan?: unknown;
  [field: string]: unknown;
}
export interface NativeHistoryAction {
  uid?: unknown;
  cards?: unknown;
  hole?: unknown;
  handCards?: unknown;
  operationType?: unknown;
  operate?: unknown;
  gameState?: unknown;
  bet?: unknown;
  [field: string]: unknown;
}
export interface NativeHistoryRules {
  seeCardNo?: unknown;
  maxPeople?: number;
}
export interface NativeHistoryParticipant extends BehaviorPlayerEvidence {
  openingPoint?: number;
}
export interface NativeCaptureHand extends BehaviorHandEvidence {
  players?: NativeHistoryParticipant[];
  participants?: NativeHistoryParticipant[];
  pot?: number;
  events?: NativeHistoryAction[];
  comparison?: unknown;
  rules?: NativeHistoryRules;
  bankerPos?: number;
  actionList?: { banker?: boolean; handResults?: unknown }[];
  bankers?: {
    bankerType: number;
    uid?: number;
    entry: { name?: unknown; icon?: unknown; proportion?: number };
    score?: number;
  }[];
}
export interface NativeCaptureTable {
  roomId?: number;
  userCenterRoomInstanceId?: string;
  roomType?: number;
  currentInning?: number;
  playMode?: number;
  ante?: number;
  forceShowCard?: boolean;
  roomRules?: NativeHistoryRules;
}
export interface NativePublicResult {
  resultList?: NativeHistoryPlayer[];
  winUid?: number;
  [field: string]: unknown;
}
export interface NativeHistoryRow {
  gameRoomId?: number;
  currentInningNum?: number;
  innerEndTime?: number;
  endTime?: number;
  firstGameList: NativeHistoryPlayer[];
  secondGameList?: NativeHistoryPlayer[];
  currentInningJoin?: boolean;
  pot?: number;
  insurance?: number;
  collect?: boolean;
  excellentGame?: boolean;
  reportMsg?: unknown;
  compareResult?: unknown;
  horseCardPosition?: number;
  playMode?: number;
  seeCardNo?: unknown;
  playerList?: NativeHistoryPlayer[];
  flowerFan?: Record<string, unknown>;
  gangFan?: Record<string, unknown>;
  bankerSettles?: unknown;
  [field: string]: unknown;
}
export interface NativeHistorySnapshot {
  row: NativeHistoryRow;
  config?: Record<string, unknown>;
  events?: NativeHistoryAction[];
  ante?: unknown;
  forceShowCard?: boolean;
  finalOnly?: boolean;
  blackjackBehavior?: BlackjackBehavior & { version: number; playerId: number };
  seatChoiceBehavior?: SeatBehavior & { version: number; playerId: number };
  arrangementBehavior?: ArrangementBehavior & { version: number; playerId: number };
  mahjongBehavior?: DiscardBehavior & { version: number; playerId: number };
}
export interface NativeHistoryRecord {
  userId?: number;
  agentId?: number;
  currency?: string;
  roomId: number;
  roomInstanceId?: string;
  roomType: number;
  inning: number;
  endedAt: number;
  playMode?: number;
  room?: { ante?: unknown; seeCardNo?: unknown };
  detail: Record<string, unknown>;
}
export type NativeHistoryRecords = NativeHistoryRecord[] & { totalInning?: number };
export interface NativeHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  roomInstanceId?: unknown;
  inningNum?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  excellentGame?: unknown;
}
export interface NativeHistoryContext {
  table: NativeCaptureTable & { agentId?: number; createdAt?: number };
  session?: { userId?: number; agentId?: number; currency?: string };
  runtime?: HistoryRuntime;
}

export interface GameHistoryAccount {
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
  [field: string]: unknown;
}
export interface GameHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  roomInstanceId?: unknown;
  inningNum?: unknown;
  roomType?: unknown;
  [field: string]: unknown;
}
export interface HistoryDetailIdentity {
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  roomId?: unknown;
  roomInstanceId?: string;
  inning?: unknown;
  roomType?: unknown;
  detail?: { nativeHistory?: { row?: unknown }; [field: string]: unknown };
}
export interface NativeHistoryDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
    gameRoomUnion: { gameRoomId: unknown; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    pot?: unknown;
    memberResults: {
      uid?: number;
      pos?: number;
      userInfo?: NativeHistoryPlayer["userInfo"];
      openingPoint?: number;
      point?: number;
      score?: number;
    }[];
  }[];
}

/** Settled records may retain older protocol fields. Extra fields are opaque;
 * the formatter only interprets the named replay fields below. */
export interface StoredReplayAction {
  uid?: unknown;
  operate?: unknown;
  operationType?: unknown;
  gameState?: unknown;
  replayOrder?: unknown;
  pot?: unknown;
  bet?: unknown;
  currentBetScore?: unknown;
  roundBetScore?: unknown;
  totalBetScore?: unknown;
  cards?: number[];
  board?: number[];
  [field: string]: unknown;
}
export interface StoredReplayPlayer {
  uid?: unknown;
  score?: unknown;
  userName?: unknown;
  userIcon?: unknown;
  name?: unknown;
  icon?: unknown;
  posName?: unknown;
  pos?: unknown;
  openingPoint?: unknown;
  isWin?: unknown;
  folded?: boolean;
  cards?: number[];
  commonPoker?: number[];
  handPais?: number[];
  cardTypePokers?: number[];
  showCards?: number[] | boolean | null;
  cardTypeId?: unknown;
  cardTypeInfo?: { cardTypeId?: unknown; handCardList?: number[]; pokerEnumList?: string[] };
  userInfo?: {
    uid?: unknown;
    userName?: unknown;
    name?: unknown;
    userIcon?: unknown;
    icon?: unknown;
  };
  operateList?: StoredReplayAction[];
  winInsurance?: unknown;
  insuranceBet?: unknown;
  insuranceProfit?: unknown;
  totalInsuranceAmount?: unknown;
  winInsuranceScore?: unknown;
  [field: string]: unknown;
}
export interface StoredReplayHand {
  gameRoomId?: number;
  currentInningNum?: number;
  innerEndTime?: number;
  endTime?: number;
  firstGameList: StoredReplayPlayer[];
  secondGameList?: StoredReplayPlayer[];
  roundEvents?: StoredReplayAction[];
  forceShowCard?: boolean;
  pot?: unknown;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
  playMode?: number;
  [field: string]: unknown;
}
export interface ReplayFormatTable {
  roomId?: number;
  roomType?: number;
  playMode?: number;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
  history?: StoredReplayHand[];
  historyTotalInning?: number;
  forceShowCard?: boolean;
  config?: { id?: string; maxPeople?: unknown };
  criticalFlag?: boolean;
  criticalAnte?: number;
  criticalInterval?: string;
}
export interface ReplayListRequest {
  roomId?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  excellentGame?: unknown;
}
export interface ClientReplayAction extends StoredReplayAction {
  operate: number;
  operationType: number;
}
export interface ClientReplayPlayer {
  uid: number;
  userName: string;
  userIcon: string;
  userInfo: UserInfo & { userName: string; userIcon: string };
  posName: number;
  score: number;
  isWin: boolean;
  cardTypeId: number;
  cardTypePokers: number[];
  handPais: number[];
  showCards: number[];
  cards: number[];
  commonPoker: number[];
  operateList: ClientReplayAction[];
}
export interface ClientReplayHand {
  insurance?: number;
  publicRoundId?: string;
  gameRoomId?: number;
  currentInningNum?: number;
  innerEndTime?: number;
  endTime?: number;
  firstGameList: ClientReplayPlayer[];
  secondGameList: ClientReplayPlayer[];
  playMode?: number;
  initialBet?: number;
}
export interface ReplayList {
  excellentGame: boolean;
  isOfflineData: boolean;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
  beginNum?: number;
  endNum?: number;
  totalNum: number;
  roomTypeName: string;
  blind: string;
  gameRoomId?: number;
  playBackList: ClientReplayHand[];
}
export interface ReplayInningPlayer {
  uid: number;
  userName: string;
  userIcon: string;
  posName: number;
  score: number;
  isWin: boolean;
  cardTypeId: number;
  handPais: number[];
  showCards: number[];
  cardTypePokers: number[];
  commonPokerList: number[];
  operateList: ClientReplayAction[];
  winInsurance: number;
  insuranceBet: number;
  insuranceProfit: number;
  totalInsuranceAmount: number;
  winInsuranceScore: number;
  cardTypeInfo?: { cardTypeId: number; handCardList: number[]; pokerEnumList: string[] };
}
export interface ReplayDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
    gameRoomUnion: { gameRoomId: number; roomId: number; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    memberResults: {
      uid: number;
      pos: number;
      posName: number;
      pais: number[];
      score: number;
      point: number;
      openingPoint: number;
      userInfo: UserInfo & { userName: string; userIcon: string };
    }[];
    pot?: number;
    totalInsurance?: number;
  }[];
}

export interface ReplayCaptureSeat {
  uid?: number;
  name?: unknown;
  icon?: unknown;
  pos?: number;
  posName?: number;
  openingPoint?: number;
  hole?: number[];
}
export interface ReplayCaptureHand {
  board?: number[];
  participants?: ReplayCaptureSeat[];
  statsPlayers?: ReplayCaptureSeat[];
  pot?: number;
  replayActions?: StoredReplayAction[];
  replayEvents?: StoredReplayAction[];
  initialBet?: number;
  playMode?: number;
}
export interface DevelopmentReplayHand extends ReplayCaptureHand {
  board: number[];
  replayActions: StoredReplayAction[];
  replayEvents: StoredReplayAction[];
}
export interface ReplayCaptureTable extends ReplayFormatTable {
  members?: ReplayCaptureSeat[];
  currentInning?: number;
  userCenterRoomInstanceId?: string;
}
export interface ReplayCaptureResult {
  uid?: number;
  score?: number;
  isWin?: boolean;
  insuranceBet?: number;
  insuranceProfit?: number;
  showCards?: number[];
  cardTypeId?: number;
  cardTypeInfo?: StoredReplayPlayer["cardTypeInfo"];
}
export interface ReplayAccount {
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
}
export interface ReplayQueryRequest extends ReplayListRequest {
  gameRoomId?: unknown;
  roomInstanceId?: unknown;
  inningNum?: unknown;
  roomType?: unknown;
  roomCreatedAt?: unknown;
}
/** The history transport validates the records container. These fields belong
 * to the original settlement schema, before account/room/inning matching. */
export interface ReplaySourceRecord {
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  roomId?: unknown;
  roomInstanceId?: string;
  roomType?: unknown;
  inning?: unknown;
  playMode?: number;
  room?: { smallBlind?: number; bigBlind?: number; initialBet?: number };
  detail?: { replay?: StoredReplayHand };
}
export interface AuthorizedReplayRecord extends ReplaySourceRecord {
  detail: { replay: StoredReplayHand };
}
export type ReplayQueryResult = ReplayList | ReplayDetail | null;
export interface ReplayReadState {
  pending: Map<string, Promise<ReplayQueryResult>>;
}
export interface ReplayReadRuntime extends HistoryRuntime {
  holdemReplayReads?: ReplayReadState;
}

export interface UserCenterPlayer {
  uid?: unknown;
  name?: unknown;
  userName?: unknown;
  score?: number;
  isWin?: unknown;
  handPais?: number[];
  showCards?: number[];
  commonPoker?: number[];
  takeIn?: unknown;
  userInfo?: unknown;
}
export interface UserCenterDetail {
  firstGameList?: unknown;
  commonCards?: number[];
  [field: string]: unknown;
}
export interface UserCenterRecord {
  publicRoundId?: string;
  id?: unknown;
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
  gameId?: string;
  roomType: number;
  roomId: number;
  roomInstanceId?: string;
  inningId?: string;
  inning: number;
  endedAt: number;
  effectiveBet?: number;
  net: number;
  balance?: number;
  playMode?: number;
  privateRoom?: boolean;
  takeIn?: unknown;
  players?: UserCenterPlayer[];
  detail?: UserCenterDetail;
  room?: {
    createdAt?: number;
    totalTakeIn?: unknown;
    roomResults?: unknown;
    [field: string]: unknown;
  };
  aggregate?: {
    net?: number;
    ownInsuranceProfit?: number;
    totalInsurance?: number;
    roomSummaryPending?: boolean;
    totalHands?: number;
    startedAt?: number;
    manualBetNum?: number;
    effectiveBet?: number;
  };
}
export interface UserCenterQuery {
  userId: number;
  agentId: number;
  currency: string;
  kind: HistoryKind;
  page: number;
  size: number;
  startTime: number;
  endTime: number;
  roomType?: number;
  roomId?: number;
  roomInstanceId?: string;
  inning?: number;
  sortDesc?: boolean;
}
export interface UserCenterLog {
  id?: unknown;
  createTime?: unknown;
  point?: unknown;
  lastPoint?: unknown;
  sourceType?: unknown;
  sourceId?: unknown;
  roomType?: unknown;
  [field: string]: unknown;
}
export interface UserCenterSource {
  records?: UserCenterRecord[];
  logs?: UserCenterLog[];
  total?: number | null;
  totalScore?: number | null;
  paged?: boolean;
  match?: UserCenterMatchRow | null;
  matches?: UserCenterMatchRow[];
}
export interface UserCenterCards {
  ownCards: number[];
  commonCards: number[];
  winCards: number[];
  winName: string;
  winScore: number;
}
export interface UserCenterHandRow {
  gameRoomId: number;
  roomInstanceId?: string;
  currInning: number;
  currentInningNum: number;
  endTime: number;
  innerEndTime: number;
  ownScore: number;
  effectiveBet?: number;
  firstGameList: unknown;
  roomType: number;
  playMode: number;
  [field: string]: unknown;
}
export interface UserCenterRoomSummary {
  ownInsuranceProfit?: number;
  totalInsurance?: number;
  id: number;
  gameRoomId: number;
  roomInstanceId?: string;
  roomType: number;
  playMode: number;
  createTime: number;
  endTime: number;
  currentScore: number;
  ownScore: number;
  totalHands: number;
  totalInningNum: number;
  manualBetNum: number;
  walksNum: number;
  totalStream: number;
  totalTakeIn?: unknown;
  gameTime: number;
  roomResults: unknown;
  roomTypeName: string;
  privateRoom: boolean;
  currentActivePoint: number;
}
export interface UserCenterHands {
  infoList: UserCenterHandRow[];
  totalInning: number;
  ownJoinInning: number;
  ownScore: number;
  roomTypeName: string;
  blind: string;
}
export interface UserCenterBattles {
  infoList: (UserCenterRoomSummary | UserCenterHandRow)[];
  totalSize: number;
  totalScore: number;
  ownScore: number;
  pageNum: number;
  privateRoomOpen: boolean;
}
export interface UserCenterLogs {
  count: number;
  pageNum: number;
  logs: UserCenterLog[];
}
export interface UserCenterMatches {
  mttExploitsMsgs: UserCenterMatchRow[];
  totalScore: number;
}
export type UserCenterResult =
  | UserCenterHands
  | UserCenterBattles
  | UserCenterLogs
  | UserCenterHandRow
  | UserCenterRoomSummary
  | UserCenterMatchRow
  | UserCenterMatches
  | null;
export type UserCenterResultFor<K extends HistoryKind> = K extends "hands"
  ? UserCenterHands
  : K extends "round"
    ? UserCenterHandRow | null
    : K extends "funds" | "tickets"
      ? UserCenterLogs
      : K extends "match"
        ? UserCenterMatchRow | null
        : K extends "matches"
          ? UserCenterMatches
          : K extends "room"
            ? UserCenterRoomSummary | null
            : UserCenterBattles;

export interface TournamentPaymentView {
  receipt?: { paidGold?: unknown; paidService?: unknown };
  refund?: { refunded?: unknown };
}
export interface TournamentRegistrationView extends TournamentPaymentView {
  userId?: number;
  name?: unknown;
  avatar?: unknown;
  rank?: number;
  status?: string;
  reentries?: TournamentPaymentView[];
}
export interface TournamentPrizeView {
  status?: string;
  plan: { userId?: unknown; kind?: string; amount: number; currency?: string };
  receipt?: { amount?: unknown; currency?: unknown };
}
export interface TournamentDisplayState {
  registrations?: Record<number, TournamentRegistrationView>;
  prizes?: TournamentPrizeView[];
  invalidated?: { reason?: unknown; at?: unknown };
}
export interface TournamentDisplayRow {
  id?: unknown;
  agent_id?: unknown;
  currency?: string;
  start_time?: unknown;
  end_time?: unknown;
  championship_name?: unknown;
  game_type?: unknown;
  state?: unknown;
  current_player?: unknown;
  init_point?: unknown;
  register_gold?: unknown;
  blind_type?: unknown;
  force_show_card?: unknown;
  increase_bind_time?: unknown;
}
export interface UserCenterMatchRank {
  uid?: number;
  rank: number;
  userName: unknown;
  icon: unknown;
  point: number;
  ticketNum: number;
}
export interface UserCenterMatchRow {
  id: number;
  championshipName: unknown;
  roomType: number;
  gameType: number;
  startDate: number;
  invalidated?: boolean;
  invalidReason?: unknown;
  invalidAt?: unknown;
  status: number;
  myRank: number;
  rewardAmount: number;
  ticketNum: number;
  currentPlayer: number;
  initPoint: number;
  registerGold: number;
  blindType: number;
  forceShowCard: boolean;
  gameTime: number;
  increaseBindTime: number;
  MTTUserRanks: UserCenterMatchRank[];
  myUserRank: UserCenterMatchRank | { uid?: number; userName: unknown; icon: unknown };
  net: number;
}

// 比赛

export interface TournamentBlindLevel extends Record<string, unknown> {
  type: number;
  level?: number;
  min: number;
  max: number;
  bet: number;
  interval: number;
}
export interface TournamentClock {
  delayMs?: number;
  completedRestIndex?: number | null;
  waitingIndex?: number | null;
  restUntil?: number;
  pauseRequested?: boolean;
  pauseAt?: number | null;
  registrationDelayMs?: number;
  autoPauseIndex?: number | null;
  autoBoundaryAt?: number;
  completedPauseIndex?: number;
  currentBlindLv?: number | null;
  nextBlindAt?: number;
  bigBlind?: number;
}
export interface TournamentBlindConfig {
  startedAt: number;
  levels: TournamentBlindLevel[];
}
export interface TournamentClockTable {
  hand?: unknown;
  phase?: string;
  startAt: number;
  mtt: { clock?: TournamentClock; closed?: boolean; paused?: boolean };
}
export interface TournamentClockMatch {
  config: TournamentBlindConfig;
  clock?: TournamentClock;
  tables: TournamentClockTable[];
  finished?: boolean;
}
export interface TournamentRegistrationRow extends Record<string, unknown> {
  state?: unknown;
  start_time?: unknown;
  delay_register_level?: unknown;
  delay_register_time?: unknown;
  rebuy_time?: unknown;
  invalidated?: unknown;
}
export interface TournamentRegistrationClock extends TournamentClock {}
export interface TournamentRegistrationEntry {
  late?: unknown;
  reentry?: unknown;
  reentryNumber?: unknown;
}

export interface TournamentEliminationInput {
  uid?: unknown;
  point?: unknown;
  openingPoint?: unknown;
}
export interface TournamentEliminatedPlayer {
  uid: number;
  point: 0;
  openingPoint: number;
}
export interface TournamentEliminationGroup<T = unknown> {
  openingPoint: number;
  players: (T & TournamentEliminatedPlayer)[];
}
export interface TournamentEliminationOrder {
  <T>(players: readonly T[]): (T & TournamentEliminatedPlayer)[];
  (players: unknown): TournamentEliminatedPlayer[];
}
export interface TournamentFinalRankInput {
  userId?: unknown;
  uid?: unknown;
  rank?: unknown;
}
export type TournamentAdminKind = "agent" | "platform" | "dev";
export interface TournamentAdminActor {
  agentId: number;
  kind: TournamentAdminKind;
}
export interface TournamentTermination {
  reason: string;
  actor: TournamentAdminActor;
}
export interface TournamentAdminPayment {
  userId?: number;
  status?: string;
  lastError?: unknown;
  plan?: { userId?: number } | null;
}
export interface TournamentAdminEntry extends TournamentAdminPayment {
  reentries?: TournamentAdminPayment[];
}
export interface TournamentSnapshotEntry extends TournamentAdminEntry {
  userId: number;
  name?: string;
  avatar?: unknown;
  points?: number;
  rank?: number;
  roomId?: number;
  plan: { userId?: number; gold: number; service: number; currency: string };
}
export interface TournamentProjectionRow extends TournamentRegistrationRow {
  id?: unknown;
}
export interface TournamentManualPause extends Record<string, unknown> {
  paused: boolean;
  version: number;
}
export interface TournamentProjectionState<
  E extends TournamentAdminEntry = TournamentSnapshotEntry,
> extends Record<string, unknown> {
  seq?: number;
  registrations?: Record<string, E>;
  tables?: unknown[];
  clock?: TournamentClock;
  frozenBlinds?: unknown;
  gameServerInstanceId?: string;
  archived?: unknown;
  manualPause?: TournamentManualPause;
  termination?: { reason: string; at: number; actor?: TournamentAdminActor };
  invalidated?: { reason: string; at: number; [field: string]: unknown };
  prizes?: TournamentAdminPayment[];
  cancelReason?: string;
}
export interface TournamentAdminAgent {
  agent_id?: unknown;
  token?: unknown;
}
export interface TournamentAdminRuntime {
  env?: string;
  config?: { admin_token?: unknown; admin_agents?: unknown; [field: string]: unknown };
}
export interface TournamentAdminBody {
  agent_id?: unknown;
  match?: { agent_id?: unknown } | null;
}
export type TournamentAdminRequest = Request<
  Record<string, string>,
  unknown,
  TournamentAdminBody,
  Record<string, unknown>
> & {
  adminAgentId?: number;
  adminScope?: TournamentAdminActor;
};

export interface TournamentControlBody {
  content?: unknown;
  signature?: unknown;
}
export interface TournamentControlDocument {
  at?: unknown;
  nonce?: unknown;
  payload?: unknown;
}
export interface TournamentControlResponse {
  code?: unknown;
  error?: unknown;
  reason?: unknown;
  data?: unknown;
}
export interface SignedTournamentControl {
  type: "tournament-control";
  content: string;
  signature: string;
}

export interface TournamentPaymentPlan extends Record<string, unknown> {
  key: string;
}
export interface TournamentChargePlan extends TournamentPaymentPlan {
  gold: number;
  service: number;
  total: number;
  currency: string;
  ticketId?: number;
  ticketCount?: number;
  ticketCredit?: boolean;
  ticketOnly?: boolean;
}
export type TournamentPaymentOperation = "charge" | "refund" | "award" | "query";
/** The payment adapter does not validate receipts; the caller's original
 * amount/identity checks remain responsible for interpreting results. */
export interface TournamentPaymentAuthority {
  matchPayment(
    operation: TournamentPaymentOperation,
    plan: TournamentPaymentPlan,
    includeService?: boolean,
  ): Promise<unknown>;
}
export interface TournamentPaymentState {
  status?: unknown;
  receipt?: unknown;
  refund?: unknown;
}
export interface TournamentPaymentError {
  status?: unknown;
}
export interface TournamentChargeReceipt {
  key?: unknown;
  currency?: unknown;
  paidGold?: unknown;
  paidService?: unknown;
  ticketCreditAmount?: unknown;
  creditTicketCount?: unknown;
  grossGold?: unknown;
  grossService?: unknown;
  ticketRate?: unknown;
  paidTicketCount?: unknown;
  ticketId?: unknown;
}

export interface TournamentRequestPayload {
  agentId?: unknown;
  matchId?: unknown;
  action?: unknown;
  operation?: unknown;
  [field: string]: unknown;
}
export interface TournamentDedupEntry {
  value: unknown;
  expiresAt: number;
}
export interface TournamentDedupState {
  entries: Map<string, TournamentDedupEntry>;
  pending: Map<string, Promise<unknown>>;
  sweep?: () => void;
  timer?: ReturnType<typeof setInterval> | null;
}
export interface TournamentDedupRuntime {
  clock?: () => number;
  tournamentIdempotency?: TournamentDedupState;
}

// RPC 服务与适配器

export interface AuthResult {
  success: boolean;
  userId: UserId;
  isReEnter: boolean;
  message: string;
}

export interface LoginProfile {
  userId: UserId;
  userName: string;
  userIcon?: string | number;
  agentId: AgentId;
  topAgentId: AgentId;
  currency?: string | { symbol: string };
  walletAmount: Score;
}

export interface GatewayRpcService {
  authenticate(token: string, userId: UserId): Promise<AuthResult>;
  getLoginData(userId: UserId): Promise<LoginProfile>;
  validateToken(token: string, userId: UserId): Promise<boolean>;
}

export interface CommonRpcService {
  getBalance(userId: UserId, agentId: AgentId): Promise<Score>;
  debit(userId: UserId, amount: Score): { ok: boolean } | Promise<{ ok: boolean }>;
  credit(userId: UserId, amount: Score): { ok: boolean } | Promise<{ ok: boolean }>;
}

export interface LobbyRpcService {
  listRooms(): Promise<RoomConfig[]>;
  listMatches(): Promise<WireObject[]>;
  getMatch(id: number): Promise<WireObject | null>;
}

export type BusListener = (message: string) => void;
export interface BusRpcService {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string, listener: BusListener): (() => void) | void;
  close(): Promise<void> | void;
}

export type RpcResult<T extends WireValue> = { code: number; data: T; message?: string };

export type ModuleTypeName = (typeof ModuleType)[keyof typeof ModuleType];

/** Both modes supply these original capabilities. Production-only methods
 * stay optional until the caller establishes its runtime/provider mode. */
export type AdapterGateway = GatewayRpcService &
  Partial<Omit<GatewayRpcProd, keyof GatewayRpcService>>;
export type AdapterCommon = {
  getBalance(userId: number, agentId?: number): Promise<number>;
  debit(userId: number | undefined, amount: unknown): WalletBalanceResult;
  credit(userId: number | undefined, amount: unknown): WalletBalanceResult;
} & Partial<Omit<CommonRpcProd, "getBalance" | "debit" | "credit">>;
export type AdapterLobby = Omit<LobbyRpcProd, "store" | "listFinanceGames"> & {
  store: object;
  listFinanceGames?: LobbyRpcProd["listFinanceGames"];
};
export type AdapterBus = Pick<
  BusRpcProd,
  "publish" | "subscribe" | "close" | "getCache" | "setCache" | "gameSessions"
> &
  Partial<Pick<BusRpcProd, "redis" | "cashCarry">>;
export interface RpcServiceMap {
  gateway: AdapterGateway;
  common: AdapterCommon;
  lobby: AdapterLobby;
  bus: AdapterBus;
}
/** Development modules are removed from production packages. This contract
 * describes their original factory shape without importing cache sources. */
export interface DevelopmentRpcModules {
  bus: { BusRpcDev: new () => AdapterBus };
  common: { CommonRpcDev: new () => AdapterCommon };
  gateway: { GatewayRpcDev: new () => AdapterGateway };
  lobby: { LobbyRpcDev: new () => AdapterLobby };
}

export interface GatewayEnvelope {
  code?: unknown;
  message?: string;
}
export interface GatewayAuthResponse extends GatewayEnvelope {
  success?: unknown;
  userId?: unknown;
  isReEnter?: unknown;
}
/** String/icon/currency projections follow the protobuf/provider schema;
 * only the original identity fields are checked by this gateway. */
export interface GatewayLoginFields {
  userId?: unknown;
  agentId?: unknown;
  topAgentId?: unknown;
  userName?: string;
  userIcon?: LoginProfile["userIcon"];
  currency?: LoginProfile["currency"];
}
export interface GatewayLoginResponse extends GatewayEnvelope {
  profile?: GatewayLoginFields | null;
}
export interface GatewayTokenResponse extends GatewayEnvelope {
  valid?: unknown;
}
export interface GatewayRecordsQuery {
  userId?: unknown;
  symbol?: unknown;
  hash?: unknown;
  currency?: unknown;
  gameId?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  page?: unknown;
  size?: unknown;
}
export interface GatewayDetailQuery {
  recordId?: unknown;
  userId?: unknown;
  gameId?: unknown;
}
export interface GatewayRecordsResponse extends GatewayEnvelope {
  data?: unknown;
  total?: unknown;
}
export interface GatewayDetailResponse extends GatewayEnvelope {
  found?: unknown;
  data?: unknown;
}
export interface GatewayReportRecord extends PanelStatisticsRecord {
  detail?: PanelStatisticsRecord["detail"] & { replay?: unknown; [field: string]: unknown };
  [field: string]: unknown;
}
export interface GatewayRoomHistoryRecord extends Record<string, unknown> {
  id: string;
  agentId: number;
  gameId: string;
  roomType: number;
  roomId: number;
  roomInstanceId: string;
  inningId: string;
  inning: number;
  createdAt: number;
  endedAt: number;
}
export interface GatewayReportReceipt {
  indexed?: unknown;
  durable?: unknown;
  stored?: unknown;
}

export type ProductionFinanceMethod = FinanceMethod | "getPoolControlDecision";
export type ProductionFinanceRequest = FinanceRequest | ScratchDecisionRequest;
export type ProductionFinanceResponse = FinanceResponse | ScratchDecisionResponse;
export type ProductionPaymentOperation = "charge" | "refund" | "award" | "query";
export interface CommonProdOptions {
  lottery?: (agent: unknown) => Promise<LotteryTransport>;
}

// RPC 传输与存储

export type DataCenterMethod =
  | "authenticate"
  | "getLoginData"
  | "validateToken"
  | "getPlayer"
  | "getRecords"
  | "getRecordDetail"
  | "getGameList"
  | "getValue"
  | "setValue"
  | "updatePlayerAvatarAndGender"
  | "userLock"
  | "userUnLock"
  | "getSesson";
export interface DataCenterRpcError extends Error {
  code: number;
  status?: number;
}
export interface DataCenterCallOptions {
  deadline: Date;
}
export type DataCenterCallback = (
  error: DataCenterRpcError | null | undefined,
  response?: unknown,
) => void;
export type DataCenterUnaryMethod = (
  this: DataCenterUnaryClient,
  request: unknown,
  options: DataCenterCallOptions,
  callback: DataCenterCallback,
) => unknown;
export interface DataCenterUnaryClient {
  [method: string]: unknown;
  close?(): unknown;
}
export interface DataCenterTransportOptions {
  timeoutMs?: number;
}
/** T is a caller/provider contract. This transport only checks response
 * presence; business codes and payload fields retain their existing guards. */
export type DataCenterTransport = Record<
  DataCenterMethod,
  <T = unknown>(request: unknown) => Promise<T>
> & { close(): unknown };
export interface DataCenterCached {
  key: string;
  transport: DataCenterTransport;
}
export interface DataCenterOpening {
  key: string;
  promise: Promise<DataCenterTransport>;
}

export interface LotteryEndpointConfig {
  address?: unknown;
  agents?: Readonly<Record<string, PropertyKey | undefined>>;
  nodes?: Readonly<Partial<Record<PropertyKey, unknown>>>;
}
export type LotteryMethod =
  | "bet"
  | "prePay"
  | "renewReservation"
  | "settlement"
  | "getRoundFinanceState"
  | "cancelBet"
  | "getPoolControlDecision"
  | "getBalance"
  | "scratchAction";
/** Only the business code is validated by the transport. Economic fields and
 * JSON payloads belong to the original facade/game validation paths. */
export interface LotteryResponse {
  code: number;
  [field: string]: unknown;
}
export interface LotteryRpcError extends Error {
  code: number;
  status?: number;
  uncertain?: boolean;
}
export interface LotteryCallOptions {
  deadline: Date;
}
export type LotteryCallback = (
  error: LotteryRpcError | null | undefined,
  response?: unknown,
) => void;
export type LotteryUnaryArguments =
  | [request: unknown, options: LotteryCallOptions, callback: LotteryCallback]
  | [request: unknown, metadata: Metadata, options: LotteryCallOptions, callback: LotteryCallback];
export type LotteryUnaryMethod = (
  this: LotteryUnaryClient,
  ...args: LotteryUnaryArguments
) => unknown;
/** Generated gRPC methods are looked up dynamically; their callable shape is
 * interpreted at the existing client injection boundary. */
export interface LotteryUnaryClient {
  [method: string]: unknown;
  close?(): unknown;
}
export interface LotteryTransportOptions {
  timeoutMs?: number;
  metadata?: Metadata;
}
export type LotteryTransport = Record<
  LotteryMethod,
  (request: unknown) => Promise<LotteryResponse>
> & { close(): unknown };

export interface StorageMessage {
  phase: string;
  payload: string;
}
export interface StorageRequest {
  operation: string;
  payload: string;
}
export interface StorageRpcError extends Error {
  code: number;
  status?: number;
}
export interface StorageCallOptions {
  deadline: Date;
}
export interface StorageMatchStream {
  on(event: "error", listener: (error: StorageRpcError) => void): unknown;
  on(event: "data", listener: (message: StorageMessage) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  write(request: StorageRequest): unknown;
  end(): unknown;
  cancel(): unknown;
}
export interface StorageClient {
  Call(
    request: StorageRequest,
    metadata: Metadata | undefined,
    options: StorageCallOptions,
    callback: (error: StorageRpcError | null | undefined, response?: StorageMessage) => void,
  ): unknown;
  MatchTransaction(metadata: Metadata | undefined, options: StorageCallOptions): StorageMatchStream;
  close(): unknown;
}
/** JSON fields are interpreted only as far as the original snapshot guard. */
export interface StorageRawMatchSnapshot {
  row?: { id?: unknown; [field: string]: unknown } | null;
  state?: { registrations?: unknown; outbox?: unknown; [field: string]: unknown } | null;
}
export interface StorageMatchDocument {
  row: { id?: unknown; [field: string]: unknown };
  state: { registrations: unknown; outbox: unknown[]; [field: string]: unknown };
  [field: string]: unknown;
}
export type StorageMatchStage = "begin" | "absent" | "working" | "commit" | "committed";
export type StorageMatchWork<T> = (document: StorageMatchDocument) => T | PromiseLike<T>;
export interface StorageTransportOptions {
  metadata?: Metadata;
  timeoutMs?: number;
  transactionTimeoutMs?: number;
}
export interface StorageTransport {
  /** T is the caller's provider contract; parsing JSON does not validate T. */
  call<T = unknown>(operation: string, payload?: unknown): Promise<T>;
  withMatch<T>(id: unknown, work: StorageMatchWork<T>): Promise<T | null>;
  close(): void;
}
export interface StorageCached {
  address: string;
  token: string;
  transport: StorageTransport;
}
export interface StorageOpening {
  address: string;
  token: string;
  promise: Promise<StorageTransport>;
}

/** These are existing data-center result contracts, not JSON validators.
 * Configuration metadata retains its original wire values until interpreted. */
export interface DataCenterStoreResults {
  listRooms: RoomConfig[];
  listFinanceGames: FinanceGameRoute[];
  listMatches: WireObject[];
  listTickets: WireObject[];
  listRates: WireObject[];
  listAwards: WireObject[];
  listBlinds: WireObject[];
  listMatchPlayers: WireObject[];
  listMatchRooms: WireObject[];
  listSchedules: WireObject[];
  getMatch: WireObject | null;
  getAward: WireObject | null;
  deleteBlinds: unknown;
  deleteMatch: WireObject | null;
  deleteTicket: unknown;
  readMatch: StorageMatchDocument | null;
  issueTickets: unknown;
  insertMatch: WireObject;
  publishMatches: WireObject[];
  insertTicket: WireObject;
  upsertRate: WireObject;
  insertAward: WireObject;
  insertBlinds: WireObject;
  updateMatch: WireObject | null;
  updateTicket: WireObject | null;
  updateAward: WireObject | null;
  updateBlinds: WireObject | null;
  countUnusedTickets: number;
  saveSchedule: WireObject;
  ensureOccurrence: WireObject | null;
}
export type StoreOperation = keyof DataCenterStoreResults;
export type StoreListOperation =
  | "listRooms"
  | "listFinanceGames"
  | "listMatches"
  | "listTickets"
  | "listRates"
  | "listAwards"
  | "listBlinds"
  | "listMatchPlayers"
  | "listMatchRooms"
  | "listSchedules";
export type StoreGetOperation =
  | "getMatch"
  | "getAward"
  | "deleteBlinds"
  | "deleteMatch"
  | "readMatch"
  | "deleteTicket"
  | "countUnusedTickets";
export type StoreInsertOperation =
  "insertMatch" | "insertTicket" | "upsertRate" | "insertAward" | "insertBlinds";
export type StoreUpdateOperation = "updateMatch" | "updateTicket" | "updateAward" | "updateBlinds";
export type StoreRowInput = Readonly<Record<string, unknown>>;
export interface MatchPublicationRequest {
  requestId: string;
  configHash: string;
  agents: number[];
  row: StoreRowInput;
}
export type DataCenterStore = {
  [K in StoreListOperation]: () => Promise<DataCenterStoreResults[K]>;
} & { [K in StoreGetOperation]: (id: unknown) => Promise<DataCenterStoreResults[K]> } & {
  [K in StoreInsertOperation]: (row: StoreRowInput) => Promise<DataCenterStoreResults[K]>;
} & {
  [K in StoreUpdateOperation]: (
    id: unknown,
    patch: StoreRowInput,
  ) => Promise<DataCenterStoreResults[K]>;
} & {
  publishMatches(
    request: MatchPublicationRequest,
  ): Promise<DataCenterStoreResults["publishMatches"]>;
  issueTickets(request: StoreRowInput): Promise<DataCenterStoreResults["issueTickets"]>;
  saveSchedule(id: unknown, row: StoreRowInput): Promise<DataCenterStoreResults["saveSchedule"]>;
  ensureOccurrence(
    schedule: StoreRowInput,
    slot: StoreRowInput,
    row: StoreRowInput,
  ): Promise<DataCenterStoreResults["ensureOccurrence"]>;
  withMatch<T>(id: unknown, work: StorageMatchWork<T>): Promise<T | null>;
};
export type DataCenterStoreClient = Pick<StorageTransport, "call" | "withMatch">;

/** The repository owns transaction/metadata containers. Full tournament state
 * is still interpreted by the existing match business modules. */
export interface TournamentRepository {
  readMatch(id: unknown): Promise<StorageMatchDocument | null>;
  listSchedules(): Promise<Record<string, unknown>[]>;
  saveSchedule(id: unknown, row: StoreRowInput): Promise<Record<string, unknown>>;
  ensureOccurrence(
    schedule: StoreRowInput,
    slot: StoreRowInput,
    row: StoreRowInput,
  ): Promise<Record<string, unknown> | null>;
  withMatch<T>(id: unknown, work: StorageMatchWork<T>): Promise<T | null>;
}
export interface DevelopmentTournamentExports {
  createDevTournamentStore(runtime: GameRuntime): TournamentRepository;
}

export interface RedisSubscriber {
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  subscribe(channel: string): unknown;
  disconnect(): unknown;
}
export interface BusRedisSet {
  (key: string, value: string, expiry: "EX", seconds: number): Promise<unknown>;
  (
    key: string,
    value: string,
    expiry: "PX",
    milliseconds: number,
    condition: "NX",
  ): Promise<unknown>;
}
export interface SessionRedis {
  eval?(script: string, keyCount: number, ...args: (string | number)[]): Promise<unknown>;
  expire?(key: string, seconds: number): Promise<number>;
  set?: BusRedisSet;
  incr?(key: string): Promise<unknown>;
  publish?(channel: string, message: string): unknown;
  duplicate?(): RedisSubscriber;
}
export interface BusRedis extends SessionRedis {
  scan?(
    cursor: string,
    match: "MATCH",
    pattern: string,
    count: "COUNT",
    size: number,
  ): Promise<[string, string[]]>;
  get(key: string): Promise<string | null>;
  set: BusRedisSet;
  publish(channel: string, message: string): unknown;
  disconnect?(): unknown;
}
export interface ProductionDependencies {
  redis: BusRedis | null;
}
export type BusHandlers = Map<string, BusListener[]>;

export interface LeaseAccount {
  agentId?: number;
  userId?: number;
  currency?: string;
}
export interface CashLeaseInput {
  token?: unknown;
  tableKey?: unknown;
  amount?: unknown;
  revision?: unknown;
}
/** Existing Redis/Lua record contract; parsing does not validate every field. */
export interface CashLeaseRecord {
  token: string;
  tableKey: string;
  amount: number;
  revision: number;
  userId?: number;
  agentId?: number;
  currency?: string;
  ttlMs?: number;
  expiresAt?: number;
}
export interface LeaseSession extends LeaseAccount {
  socketId?: string;
  loginId?: string;
  roomId?: number;
  gameId?: string;
  roomType?: number;
  inRoom?: boolean;
  hasJoined?: boolean;
}
export interface SessionClaimOptions {
  identity?: unknown;
  allowPair?: boolean;
  requirePair?: boolean;
  attempt?: number;
}
export interface SessionInput extends SessionClaimOptions {
  instanceId?: string;
  socketId?: string;
  loginId?: string;
  hasJoined?: boolean;
  roomId?: number;
  gameId?: string;
  roomType?: number;
  inRoom?: boolean;
}
export interface SessionPeer extends SessionInput {
  role: "primary" | "hundred";
  generation?: number;
}
export interface SessionRecord {
  loginId?: string;
  generation: number;
  primary: SessionPeer;
  paired: SessionPeer[];
  expiresAt: number;
}
export interface SessionBackend {
  records: Map<string, SessionRecord>;
  sequences: Map<string, number>;
  tails: Map<string, Promise<void>>;
  events: EventEmitter;
  subscriber?: RedisSubscriber;
}
export interface SessionStoreOptions {
  redis?: SessionRedis | null;
  backend?: SessionBackend;
  instanceId?: string;
  ttlMs?: number;
  required?: boolean;
}
export interface SessionClaimResult {
  ok: boolean;
  loginId?: string;
  generation?: number;
  role?: "primary" | "hundred";
  revokedLoginId?: string;
  stale?: boolean;
  auxiliaryAbsent?: boolean;
}
/** Memory uses booleans; Redis Lua returns numeric flags, preserved as before. */
export type SessionFlag = boolean | number | null;
export interface SessionRevocation {
  event: "revoke";
  loginId?: string;
  reason: "replaced" | "primary-closed";
}
