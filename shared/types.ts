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
  game_ws_port?: number;
  client_web_port?: number;
  client_web_workers?: unknown;
  data_center?: string;
  dataCenter?: string;
  data_center_service?: string;
  data_center_token?: string;
  data_center_timeout_ms?: unknown;
  lottery?: string | import("./rpc/types/lottery-transport-types.ts").LotteryEndpointConfig;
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
  finance?: { provider: "lottery"; room_types: number[]; banker_net?: boolean };
}
export interface RoomConfig extends Record<string, unknown> {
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
  roomLeave?: import("../game-server/src/room-departure-types.ts").DepartureLedger;
  hundredSubscriptions?: Map<
    number,
    import("../game-server/src/core/hundred-subscription-types.ts").HundredSubscriptionEntry
  >;
  seatView?: { key: string; offset: number };
  playerPanelNotes?: Map<number, import("./player-panel-types.ts").PlayerNote>;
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
  retireWhenHandEnds?: boolean;
  closureTask?: Promise<void>;
  admissionTask?: Promise<void>;
  partialCarryOutTask?: Promise<void>;
  hundredCycleTask?: Promise<void> | null;
  fairCodes?: Map<number, import("../game-server/src/core/fair-types.ts").FairProof>;
  fairPersistence?: import("../game-server/src/core/fair-types.ts").FairPersistence;
  closure?: import("../game-server/src/core/room-types.ts").RoomClosure;
  partialCarryOut?: import("../game-server/src/core/seat-admission-types.ts").PartialSeatPayout;
  roundAdmission?: {
    inning: number;
    payouts: import("../game-server/src/core/seat-admission-types.ts").RoundSeatPayout[];
  };
  roomFeatures?: import("../game-server/src/core/room-types.ts").RoomStats;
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
export type RoundFinanceState = import("../game-server/src/wallet/round-types.ts").RoundState;
export interface GameSocket {
  readyState: number;
  send(data: string | Buffer | ArrayBuffer): void;
  close?(code?: number, reason?: string): void;
}
export interface GameRegistry {
  tables: Map<string, RoomState>;
  sessions: Map<object, PlayerSession>;
  roomPoolState?: import("../game-server/src/core/room-pool-types.ts").PoolState;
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
  hotVersion?: string | number;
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
