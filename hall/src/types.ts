import type {
  ServiceConfig,
  Environment,
  RoomConfig,
  GameServerNode,
  RedisCommands,
  TournamentClock,
  HistoryRuntime,
  UserCenterQuery,
  UserCenterResult,
} from "../../shared/types";
import type { ServiceLogger } from "../../shared/logger";
import type { RpcAdapter } from "../../shared/rpc/index";
import type { RpcWallet } from "../../game-server/src/wallet/types";
import type { Request, Response, RequestHandler } from "express";
import type { RobotPolicyStore } from "../../game-server/src/core/robot/policy-types";

// Boot
/** The service entry supplies these RPC and store instances to the app. */
export interface HallBootRuntime {
  config: ServiceConfig;
  env: Environment;
  log: ServiceLogger;
  rpc: RpcAdapter;
  wallet: RpcWallet;
  matchStore: HallMatchStore;
  roomStore: HallRoomStore;
  store: RpcAdapter["lobby"];
  bus: RpcAdapter["bus"];
  gateway: RpcAdapter["gateway"];
  robotPolicy?: RobotPolicyStore;
}
export interface HallProxyLogger {
  info?(...values: unknown[]): void;
  error?(...values: unknown[]): void;
}
export interface HallBootError {
  message?: unknown;
}

// Store
/** Original RPC/PubSub row values. Cache keys are converted, row fields are not. */
export interface HallMatchRow extends Record<string, unknown> {
  id?: unknown;
  state?: unknown;
  championship_name?: unknown;
}
export interface HallMatchPlayerRow extends Record<string, unknown> {
  match_id?: unknown;
  player_id?: unknown;
}
export interface HallMatchTableRow extends Record<string, unknown> {
  match_id?: unknown;
  room_id?: unknown;
}
export interface HallMetadataRow extends Record<string, unknown> {
  id?: unknown;
  deleted?: unknown;
}
export interface HallMetadataRows {
  awards?: Iterable<HallMetadataRow> | null;
  blinds?: Iterable<HallMetadataRow> | null;
}
export interface HallMetadataDelta {
  kind?: unknown;
  row?: HallMetadataRow | null;
}
export interface HallCacheEnvelope {
  event?: unknown;
  data?: unknown;
}
export interface HallMatchDelta extends HallMatchRow, HallMatchPlayerRow {
  match?: HallMatchRow | null;
  sequence?: unknown;
  players?: Iterable<HallMatchPlayerRow> | null;
  tables?: HallMatchTableRow[] | null;
}
export interface HallMatchStore {
  replaceMetadata(rows: HallMetadataRows): void;
  getAward(id: unknown): HallMetadataRow | undefined;
  getBlinds(id: unknown): HallMetadataRow | undefined;
  replaceMatches(rows: Iterable<HallMatchRow> | null | undefined): void;
  replacePlayers(rows: Iterable<HallMatchPlayerRow> | null | undefined): void;
  replaceTables(rows: Iterable<HallMatchTableRow> | null | undefined): void;
  upsertMatch(row: HallMatchRow | null | undefined): void;
  getMatch(id: unknown): HallMatchRow | null;
  listMatches(): HallMatchRow[];
  getPlayer(matchId: unknown, playerId: unknown): HallMatchPlayerRow | null;
  getPlayers(matchId: unknown): HallMatchPlayerRow[];
  getTables(matchId: unknown): HallMatchTableRow[];
  applyEnvelope(raw: unknown): void;
}
export interface HallRoomStore {
  replace(rows: RoomConfig[] | null | undefined): void;
  list(): RoomConfig[];
}

// Room pool
/** Existing JSON inputs. Numeric conversion and authentication remain at their original boundaries. */
export interface HallPoolCredentials {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
}
export interface HallPoolSelection {
  includeCandidates?: boolean;
  gameRoomConfigId?: unknown;
  roomType?: unknown;
  roomIndex?: unknown;
  reconnectRoomId?: unknown;
  gameServerId?: unknown;
  roomId?: unknown;
  gameRoomId?: unknown;
  roomInstanceId?: unknown;
  inningNum?: unknown;
  agentId?: unknown;
  request?: { roomId?: unknown; roomType?: unknown; [field: string]: unknown } | null;
}
export interface HallPoolRuntime {
  config?: ServiceConfig;
  env?: string;
  roomAllocationCursor?: unknown;
  rpc?: { bus?: { redis?: Partial<RedisCommands> } };
  bus?: { redis?: Partial<RedisCommands> };
  robotPolicy?: {
    robotsEnabled?(): boolean;
    maxHumansPerTable?(table?: { agentId?: number }): number;
    snapshot?(): { mode?: string; nonHundred?: { maxHumansPerTable?: number } };
  };
}
/** Game-server provider projections, not a validator for arbitrary JSON. */
export interface HallPoolRoom {
  roomId: number;
  roomType: number;
  roomIndex: number;
  gameRoomConfigId: number;
  playMode: number;
  totalPeople: number;
  /** Non-bot seated count from game-server; missing treated as unknown. */
  humanPeople?: number;
  maxPeople: number;
  gameServerId?: string;
  gameServerDomain?: string;
  hundredDomain?: string;
  carryUnresolved?: false;
  [field: string]: unknown;
}
export interface HallPoolUnresolvedCarry {
  carryUnresolved: true;
  roomId: number;
  roomType: 0;
  gameRoomConfigId?: never;
  gameServerId?: never;
}
export interface HallPoolHundredRoom {
  gameRoomConfigId: number;
  roomType: number;
  roomIndex: number;
  roomId: number;
  gameStatus: number;
  gameStatusStartTime: number;
  gameStatusDuration: number;
  serverNow: number;
  extendInfo: string;
  hundredDomain?: string;
  [field: string]: unknown;
}
export interface HallResumeSeat {
  roomId: number;
  roomType: number;
  playMode: number;
  gameRoomConfigId?: number;
  roomIndex?: number;
  mttId?: number;
}
export interface HallPoolResults {
  "resume-seat": HallResumeSeat[];
  list: HallPoolRoom[];
  allocate: HallPoolRoom;
  "carry-room": HallPoolRoom | HallPoolUnresolvedCarry | HallPoolRoom[] | null;
  "hundred-owner": GameServerNode & { agentId: number };
  "hundred-list": HallPoolHundredRoom[];
  wallet: { walletAmount: unknown };
  "smart-bet": unknown;
  "player-profile": unknown;
  "player-records": unknown;
  "room-history-detail": unknown;
  "user-center": unknown;
  "fair-code": unknown;
}
export type HallPoolAction = keyof HallPoolResults;
export interface HallPoolEnvelope {
  type?: unknown;
  instanceId?: unknown;
  code?: unknown;
  error?: unknown;
  data?: unknown;
}

// Room selection
/** Original configuration and selector values, before the existing conversions. */
export interface HallSelectionRow extends Record<string, unknown> {
  game_type?: unknown;
  room_type?: unknown;
  game_room_config_id?: unknown;
  room_index?: unknown;
  play_mode?: unknown;
  state?: unknown;
  sort_index?: unknown;
  force_show_card?: unknown;
  small_blind?: unknown;
  big_blind?: unknown;
  carry_min?: unknown;
  payload?: unknown;
  shield?: unknown;
  ante?: unknown;
  room_classification?: unknown;
  see_card_no?: unknown;
}
export interface HallRoomSelectors extends Record<string, unknown> {
  gameType?: unknown;
  subGameType?: unknown;
  roomType?: unknown;
  playMode?: unknown;
  forceShowCard?: unknown;
  gameRoomConfigId?: unknown;
  roomIndex?: unknown;
  smallBlind?: unknown;
  bigBlind?: unknown;
  ante?: unknown;
  carryMin?: unknown;
  seeCardNo?: unknown;
  roomClassification?: unknown;
  key?: unknown;
}
export interface HallSelectionPayload extends Record<string, unknown> {
  seeCardNo?: unknown;
  qznn?: { seeCardNo?: unknown } | null;
  maxPeople?: unknown;
}
export interface HallEntryConfig {
  game_server?: string;
  hundred_server?: string;
  game_shield?: unknown;
}
export interface HallEnterRoomPayload extends Record<string, unknown> {
  roomId: number;
  roomType: number;
  playMode: number;
  roomIndex: number;
  smallBlind: number;
  bigBlind: number;
  carryMin: number;
  forceShowCard: boolean;
  gameRoomConfigId: number;
  key: string;
  domain: string;
  shield: unknown;
  hundredDomain: string;
  ante?: number;
  initialBet?: number;
  roomClassification?: number;
  seeCardNo?: number;
  criticalFlag?: boolean;
  criticalAnte?: number;
  criticalInterval?: string;
  straddle?: boolean;
  aofBet?: number;
  openHundredGame?: boolean;
}

// Room status
/** Room status values are still interpreted by the original Number/label logic. */
export interface HallStatusRoom {
  roomId?: unknown;
  gameRoomConfigId?: unknown;
  roomType?: unknown;
  gameStatus?: unknown;
  gameStatusDuration?: unknown;
  gameStatusStartTime?: unknown;
  serverNow?: unknown;
}
export interface HallStatusBadgeProps {
  "data-room-status": string;
  "data-game-status": string;
  style: {
    position: "absolute";
    right: string;
    top: string;
    zIndex: number;
    borderRadius: string;
    padding: string;
    fontSize: string;
    lineHeight: string;
    background: string;
    color: string;
    pointerEvents: "none";
    whiteSpace: "nowrap";
  };
}
/** Minimal React capabilities used by the serialized factory; no runtime dependency. */
export interface HallStatusReact<Element> {
  useState(initial: () => number): [number, (now: number) => void];
  useRef<T>(value: T): { current: T };
  useEffect(effect: () => () => void, dependencies: readonly unknown[]): void;
  createElement(type: "span", props: HallStatusBadgeProps, text: string): Element;
}

// Client display
/** Configuration list elements retain original wire values until the existing conversions. */
export interface HallDisplayPrizeItem extends Record<string, unknown> {
  kind?: unknown;
  currency?: unknown;
  amount?: unknown;
}
export interface HallDisplayPrize extends Record<string, unknown> {
  rank?: unknown;
  items?: HallDisplayPrizeItem[] | null;
}
export interface HallDisplayBlind extends Record<string, unknown> {
  min?: unknown;
  max?: unknown;
  interval?: unknown;
}
/** Published tournament clocks supply these fields; this view adds no JSON validation. */
export interface HallDisplayClock extends TournamentClock {
  index?: unknown;
}
export interface HallMatchDisplayOptions {
  player?: HallMatchPlayerRow | null;
  players?: HallMatchPlayerRow[] | null;
  tables?: HallMatchTableRow[] | null;
  award?: HallMetadataRow | null;
  blinds?: HallMetadataRow | null;
  publicGameServer?: unknown;
  gameServer?: unknown;
}
export interface HallRoomDisplayRow extends Record<string, unknown> {
  payload?: unknown;
  room_type?: unknown;
  game_room_config_id?: unknown;
  play_mode?: unknown;
  room_index?: unknown;
  small_blind?: unknown;
  big_blind?: unknown;
  carry_min?: unknown;
  force_show_card?: unknown;
}
export interface HallClientRoom extends Record<string, unknown> {
  roomType: number;
  gameRoomConfigId: number;
  playMode: number;
  roomIndex: number;
  smallBlind: number;
  bigBlind: number;
  carryMin: number;
  forceShowCard: unknown;
  totalPeople: number;
  serverNow: number;
}

// User center
export interface HallCenterParams {
  userId?: unknown;
  uid?: unknown;
  token?: unknown;
  userToken?: unknown;
  pageNum?: unknown;
  pageSize?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  startDateDiff?: unknown;
  endDateDiff?: unknown;
  gameRoomId?: unknown;
  roomInstanceId?: unknown;
  id?: unknown;
  currInning?: unknown;
  inningNum?: unknown;
  sortRule?: unknown;
  roomType?: unknown;
  privateRoom?: unknown;
}
export type HallCenterFilter = Omit<UserCenterQuery, "userId" | "agentId" | "currency"> & {
  privateRoom: boolean;
};
export interface HallCenterProfile {
  userId?: unknown;
  agentId?: unknown;
  clubId?: unknown;
  currency?: { symbol?: string };
  userName?: unknown;
  name?: unknown;
  imageUrl?: unknown;
  userIcon?: unknown;
  avatar?: unknown;
  icon?: unknown;
}
export interface HallCenterGateway {
  authenticate?(token: unknown, userId: number): Promise<{ success?: unknown; userId?: unknown }>;
  getLoginData(userId: number): Promise<HallCenterProfile | null | undefined>;
}
export interface HallCenterRuntime extends HistoryRuntime {
  env?: string;
  config?: { match_server?: string };
  log?: { error(...values: unknown[]): void };
}
export interface HallCenterError {
  status?: number;
  code?: number | string;
  message?: string;
}
export interface TournamentHistoryResponse {
  code?: number;
  msg?: string;
  data?: unknown;
}
export interface HallCenterResponse<T> {
  msgCode: number | string;
  errMsg: string | null | undefined;
  data: T | null;
}
export type HallCenterHistoryResponse = HallCenterResponse<UserCenterResult>;
export type HallCenterProfileResponse = HallCenterResponse<{
  playerId: number;
  name: string;
  imageUrl: string;
  clubId: number;
}>;

// Forward
export interface HallMatchParams extends HallPoolCredentials {
  championshipsConfigId?: unknown;
  type?: unknown;
}
export type HallMatchAction = "snapshot" | "register" | "unregister" | "reenter";
export interface HallMatchForwardRuntime {
  config?: Pick<ServiceConfig, "match_server">;
  env?: string;
  matchStore?: {
    replaceMetadata?(metadata: unknown): unknown;
    applyEnvelope(envelope: { event: "match_snapshot"; data: unknown }): unknown;
  };
}
/** JSON remains unknown; the existing loop and store own snapshot interpretation. */
export interface HallMatchForwardEnvelope {
  code?: unknown;
  msg?: unknown;
  metadata?: unknown;
  data?: unknown;
}
export interface HallFairParams extends HallPoolCredentials {
  gameRoomId?: unknown;
  currentInning?: unknown;
  roomType?: unknown;
}
export interface HallSmartParams extends HallPoolCredentials {
  roomType?: unknown;
  bizType?: unknown;
  bizParam?: unknown;
}
/** Only a property view of parsed JSON, before the original validation branches. */
export interface HallSmartBusiness extends Record<string, unknown> {
  roomType?: unknown;
  strategy?: unknown;
  reqType?: unknown;
  taskId?: unknown;
  operateType?: unknown;
  goodRoadType?: unknown;
}
export interface HallForwardError {
  code?: unknown;
  message?: unknown;
}
export interface HallForwardReply<T = unknown> {
  msgCode: unknown;
  errMsg: unknown;
  data: T | null;
}
export interface HallSmartMarket {
  overview: { participantCount: number; participantAmount: number };
  marketList: unknown[];
}
export interface HallSmartTasks {
  myTasks: unknown[];
}
export interface HallSmartFallbackReply {
  msgCode: number;
  errMsg: string | null;
  data: HallSmartMarket | HallSmartTasks | null;
}

// Http
export interface HallHttpParams
  extends HallRoomSelectors, HallCenterParams, HallMatchParams, HallSmartParams {
  _matchAgent?: unknown;
}
export interface HallHttpBody extends Record<string, unknown> {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
  mttId?: unknown;
  roomId?: unknown;
  isOb?: unknown;
  request?: { roomId?: unknown; roomType?: unknown; [field: string]: unknown } | null;
}
export type HallHttpRequest = Request<
  Record<string, string>,
  unknown,
  HallHttpBody,
  Record<string, unknown>
>;
export type HallHttpResponse = Response<unknown>;
export type HallHttpHandler = RequestHandler<
  Record<string, string>,
  unknown,
  HallHttpBody,
  Record<string, unknown>
>;
export type HallHttpWork = (request: HallHttpRequest, response: HallHttpResponse) => unknown;
export interface HallHttpError {
  code?: unknown;
  status?: unknown;
  message?: unknown;
}
export interface HallHttpProfile {
  agentId?: unknown;
  clubId?: unknown;
  userName?: unknown;
  currency?: string | { symbol?: string };
}
export interface HallHttpGateway {
  /** 正式签发服务可选；仅接收网关认证后的用户 ID 和目录内的游戏 ID。 */
  getSlotsGameUrl?(userId: number, gameId: number): Promise<string>;
  authenticate?(
    token: unknown,
    userId: number,
  ): Promise<{ success: boolean; userId?: number; message?: unknown }>;
  getLoginData?(userId: number): Promise<HallHttpProfile>;
}
export interface HallHttpConfig extends ServiceConfig {
  room_population?: Record<string, unknown>;
}
export interface HallHttpRuntime {
  env?: Environment;
  config: HallHttpConfig;
  matchStore: HallMatchStore;
  roomStore: { list(): HallSelectionRow[] };
  log: { error(...values: unknown[]): void; warn?(...values: unknown[]): void };
  gateway?: HallHttpGateway;
  bus?: HallPoolRuntime["bus"];
  rpc: {
    bus?: NonNullable<HallPoolRuntime["rpc"]>["bus"];
    gateway?: HallHttpGateway;
    common: {
      getBalance(userId: number): Promise<unknown>;
      tournamentTickets?(account: {
        userId: number;
        agentId: number;
        currency: string;
      }): Promise<unknown>;
    };
    lobby: {
      listAwards?(): Promise<HallMetadataRow[]>;
      listBlinds?(): Promise<HallMetadataRow[]>;
      listFinanceGames?(): Promise<unknown>;
      countUnusedTickets(userId: number): Promise<unknown>;
    };
  };
}
/** Development files are absent from production. These contracts are checked by tests. */
export interface HallDevelopmentRecordData extends Record<string, unknown> {
  exploitsInfoMsgs: unknown[];
}
export interface HallDevelopmentRecords {
  getDevHoldemRecordDetail(
    runtime: Pick<HallHttpRuntime, "config">,
    roomId: number,
    inning: number,
    params: HallHttpParams,
  ): Promise<HallDevelopmentRecordData | null>;
}

// Web
export interface HallWebRuntime {
  config: ServiceConfig;
}
/** Host header is stringified only at the existing address helper. */
export interface HallWebHostRequest {
  headers: { host?: unknown };
}
/** Query values retain Express parsing until the original URLSearchParams call. */
export type HallWebRequest = Request<
  Record<string, string>,
  unknown,
  unknown,
  Record<string, unknown>
>;
export type HallWebResponse = Response<unknown>;
/** Dev-only module is omitted from production source/typecheck contexts. */
export interface HallWebDevelopmentPatch {
  HALL_DEV_PATCH: string;
}
