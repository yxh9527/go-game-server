import type {
  UserCenterRecord,
  RedisCommands,
  UserCenterDetail,
  ReplayCaptureTable,
  ReplayCaptureHand,
  ReplayCaptureSeat,
  ReplayCaptureResult,
  StoredReplayAction,
} from "../../../../shared/types";
import type { RoomStats } from "../room/types";

export interface ReportSession {
  userId?: number;
  agentId?: number;
  currency?: string;
  wallet?: number;
  name?: unknown;
}
export interface ReportMember extends ReplayCaptureSeat {
  member?: ReportMember;
  bot?: boolean;
  totalBet?: number;
  point?: number;
  departureSession?: ReportSession;
  [key: symbol]: { session?: ReportSession } | undefined;
}
export interface ReportHand extends ReplayCaptureHand {
  insurance?: {
    offers: ReadonlyMap<number, { fullPool: number }>;
    purchases: ReadonlyMap<number, { amount: number; hit: boolean; profit: number }>;
  };
  players?: ReportMember[];
  statsPlayers?: ReportMember[];
  participants?: ReportMember[];
}
export interface ReportResult extends ReplayCaptureResult {
  uid?: number;
  score?: number;
  xiaZhuData?: number;
  bet?: number;
  banker?: boolean;
  walletAmount?: number;
  wallet?: unknown;
  balance?: unknown;
  userName?: unknown;
  name?: unknown;
  userIcon?: unknown;
  icon?: unknown;
  handPais?: number[];
  commonPoker?: number[];
  cardTypePokers?: number[];
  posName?: number;
  operateList?: StoredReplayAction[];
  [field: string]: unknown;
}
export interface ReportPlayer extends Omit<ReportResult, "walletAmount" | "wallet" | "balance"> {
  uid?: number;
  score?: number;
  showCards?: number[];
  cardTypeInfo?: ReplayCaptureResult["cardTypeInfo"];
  userName: unknown;
  userIcon: unknown;
  handPais?: number[];
  commonPoker?: number[];
  cardTypePokers?: number[];
  posName?: number;
  operateList: StoredReplayAction[];
  userInfo: { uid: number; name: unknown; icon: unknown };
}
export interface ReportExtra {
  endedAt?: number;
  inning?: number;
  originRoomId?: number;
  key?: unknown;
  publicResult?: unknown;
  details?: Record<number, Record<string, unknown>>;
}
export interface UserCenterReport extends UserCenterRecord {
  id: string;
  userId: number;
  agentId: number;
  currency: string;
  roomInstanceId: string;
  inningId: string;
  gameId?: string;
  name?: unknown;
  replayOnly?: boolean;
  detail?: UserCenterDetail;
  smartTask?: { taskId?: unknown; attemptId?: unknown; inning: number };
}
export interface RoomHandHistoryReport {
  id: string;
  agentId: number;
  gameId: string;
  roomType: number;
  playMode: number;
  roomId: number;
  roomInstanceId: string;
  inningId: string;
  inning: number;
  createdAt: number;
  endedAt: number;
  currency: string;
  privateRoom: boolean;
  room: Record<string, unknown>;
  players: ReportPlayer[];
  publicResult: Record<string, unknown>;
  detailsByUser: Record<string, Record<string, unknown>>;
}
export interface ReportTable extends ReplayCaptureTable {
  mahjongHistory?: { inning: number }[];
  hundredHistory?: { inning: number }[];
  fairCodes?: Map<number, object>;
  agentId?: number;
  gameId?: string;
  kind?: string;
  inning?: number;
  hand?: ReportHand | null;
  members?: ReportMember[];
  userCenterCreatedAt?: number;
  userCenterRoomInstanceId?: string;
  createdAt?: number;
  ante?: number;
  roomFeatures?: RoomStats;
  cfg?: { game_room_config_id?: number; private_room?: unknown };
  roomRules?: { seeCardNo?: unknown; maxPeople?: number; maxBet?: number };
  playerSessions?: Map<number, ReportSession>;
  mtt?: { config?: { currency?: string } };
  smartTasks?: Map<
    unknown,
    { userId?: number; taskId?: unknown; activeAttempt?: { inning?: number; attemptId?: unknown } }
  >;
  recordUserCenter?(results: readonly ReportResult[], extra?: ReportExtra): void;
  [key: symbol]: { error?: boolean } | undefined;
}
export interface ReportCaptureContext {
  table: ReportTable;
  players: ReportPlayer[];
  results: readonly ReportResult[];
  uid: number;
  memberFor(uid: number): ReportMember | undefined;
}
export interface ReportRegistry {
  sessions: ReadonlyMap<unknown, ReportSession>;
  tables: ReadonlyMap<unknown, ReportTable>;
  setTable<T extends ReportTable>(roomId: number, table: T, agentId?: number, gameId?: string): T;
}
export interface UserCenterReportState {
  records: Map<string, UserCenterReport>;
  outgoing: Map<string, UserCenterReport>;
  roomOutgoing: Map<string, RoomHandHistoryReport>;
  writeTask: Promise<void> | null;
  retryAt?: number;
  failures?: number;
  originalSetTable?: ReportRegistry["setTable"];
}
export interface ReportRuntime {
  env?: string;
  registry: ReportRegistry;
  userCenterState?: UserCenterReportState;
  gateway?: unknown;
  bus?: { redis?: RedisCommands | null };
  rpc?: { gateway?: unknown; bus?: { redis?: RedisCommands | null } };
  wallet?: {
    deliver?(save: () => void): void;
    stageFinalReports?(table: ReportTable, records: readonly UserCenterReport[]): unknown;
  };
  log: { error(...values: unknown[]): void };
}
export interface ReportGateway {
  writeUserCenter?(
    batch: readonly UserCenterReport[],
  ): Promise<{ durable?: unknown; stored?: unknown } | null | undefined>;
  writeRoomHandHistory?(
    records: readonly RoomHandHistoryReport[],
  ): Promise<{ durable?: unknown; indexed?: unknown; stored?: unknown } | null | undefined>;
}
export interface ReportQuery {
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
  [field: string]: unknown;
}
