import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  GameRuntime,
  GameRegistry,
  RoomConfig,
  ServiceConfig,
  Environment,
  GameSocket,
  GameKind,
  GameServerNode,
  RoomState,
  FaultRoom,
  LeaseSession,
} from "../../shared/types";
import type { ServiceLogger } from "../../shared/logger";
import type { RpcAdapter } from "../../shared/rpc/index";
import type { RpcWallet, WalletSession, AuthorityCapabilities } from "./wallet/types";
import type { ResidentTickState } from "../../shared/resident-tick";
import type { CatalogGame } from "./games/catalog-types";
import type { GameContext, TableIO } from "./core/game-types";
import type { HundredSubscriptionRequest } from "./core/hundred/types";
import type { PanelRemarkRequest, PanelGiftRequest } from "./core/history/player-panel-types";
import type { FairPersistence } from "./core/fair/types";
import type { RobotPolicyStore } from "./core/robot/policy-types";

/** The dispatcher internals remain a separate migration boundary. */
export interface GameBootHandler {
  drainHistory?(): Promise<void>;
  onMessage(socket: GameSocket, data: Buffer): unknown;
  onClose?(socket: GameSocket): unknown;
  tick(): unknown;
  handleLocalRequest?(request: IncomingMessage, response: ServerResponse): unknown;
  getDevHoldemRecordDetail?(
    roomId: unknown,
    inning: unknown,
    userId?: unknown,
    agentId?: unknown,
  ): unknown;
}
export interface GameHandlerExports {
  createHandler(runtime: GameRuntime): Promise<GameBootHandler>;
}
export interface GameBootRuntime extends GameRuntime {
  config: ServiceConfig;
  env: Environment;
  log: ServiceLogger;
  registry: GameRegistry;
  configs: RoomConfig[];
  rpc: RpcAdapter;
  wallet: RpcWallet;
  store: RpcAdapter["lobby"];
  bus: RpcAdapter["bus"];
  gateway: RpcAdapter["gateway"];
  tournamentRooms?: { matches: ReadonlyMap<unknown, unknown> };
  residentTick?: ResidentTickState;
  sessionRenewal?: Pick<ReturnType<typeof import("./core/session-renewal").createSessionRenewal>, "tick">;
  gameServerDraining?: boolean;
  robotPolicy?: RobotPolicyStore;
  getDevHoldemRecordDetail?: GameBootHandler["getDevHoldemRecordDetail"];
}
export interface GameBootError {
  message?: unknown;
  gameTable?: FaultRoom;
}

/** Capabilities the resident owner already supplies to the handler factory.
 * The original object is retained; this view does not initialize dependencies. */
export interface HandlerRuntime {
  env?: Environment;
  config?: ServiceConfig;
  registry: GameRegistry;
  wallet: HandlerWallet;
  rpc?: { common?: object };
  bus?: object;
  log: { error(...values: unknown[]): void };
  scratchTickets?: ReturnType<
    typeof import("./core/scratch/rpc-tickets").createRpcScratchTickets
  >;
}
export interface HandlerWallet extends Partial<Pick<AuthorityCapabilities, "configureLottery">> {
  persist(session: WalletSession): unknown | PromiseLike<unknown>;
}

export interface ControlSocket {
  readyState: number;
  close?(code?: number, reason?: string): unknown;
}
export interface ControlSession extends LeaseSession {
  authenticated?: boolean;
  superseded?: boolean;
  loginRole?: "primary" | "hundred";
  sessionGeneration?: number;
  loginIdentity?: string;
  loginAttempt?: number;
  loginGroup?: string | number;
}
export interface ControlSocketState {
  closed?: boolean;
  loginTask?: Promise<unknown>;
  closeTask?: Promise<unknown>;
  pendingMessages?: number;
  actions?: Set<Promise<unknown>>;
}
export type ControlCoordinator = Pick<
  ReturnType<typeof import("../../shared/rpc/game-session-store").createGameSessionStore>,
  | "instanceId"
  | "subscribe"
  | "beginAttempt"
  | "claim"
  | "release"
  | "verify"
  | "withSession"
  | "serialize"
  | "renew"
  | "updateRoom"
>;
export interface SessionControlState {
  unsubscribe?: () => void;
  sequence: number;
  latest: Map<string, number>;
  queues: Map<string, Promise<unknown>>;
  sockets: WeakMap<ControlSocket, ControlSocketState>;
  pendingLogins?: Map<number, number>;
  latestKeysByUser?: Map<number, Set<string>>;
  instanceId?: string;
}
export interface ControlRuntime {
  sessionControl?: SessionControlState;
  bus?: { gameSessions?: ControlCoordinator };
  registry: {
    sessions: Map<ControlSocket, ControlSession>;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): { roomType?: unknown } | null;
    bind(socket: ControlSocket, session: ControlSession): unknown;
    session(socket: ControlSocket): ControlSession | null;
  };
  wallet?: { deliver(work: () => unknown): unknown };
  log?: { info?(...values: unknown[]): void; error?(...values: unknown[]): void };
}
export interface ControlHooks {
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  close(socket: ControlSocket): unknown;
  kickId: number;
}
export interface ControlCredentials {
  auxiliaryOnly?: unknown;
  [field: string]: unknown;
}
export interface ControlIdentity {
  userToken?: unknown;
  token?: unknown;
  deviceId?: unknown;
}
export type ControlEntry = [ControlSocket, ControlSession];

/** Identity and credentials are interpreted only by the existing login checks. */
export interface RoomLoginRequest extends ControlCredentials, ControlIdentity {
  userId?: unknown;
  clubId?: unknown;
  roomId?: unknown;
  openHundredGame?: unknown;
}
export interface RoomLoginSession extends ControlSession {
  userId: number;
  name: string;
  clubId: number;
  roomId: number;
  wallet: number;
  agentId: number;
  topAgentId: number;
  accumulatedWin: number;
  inRoom: boolean;
  hasJoined: boolean;
  authenticated: boolean;
  openHundredGame: boolean;
  accumulatedWinByKind: { GGL1: number; GGL2: number };
  loginIdentity: string;
  loginId: string;
  socketId: string;
  currency: string;
  icon?: unknown;
}
export interface RoomLoginProfile {
  agentId?: unknown;
  clubId?: unknown;
  topAgentId?: unknown;
  userName?: unknown;
  icon?: unknown;
  userIcon?: unknown;
  currency?: unknown;
}
export interface RoomLoginRuntime {
  config?: ServiceConfig;
  configs?: RoomConfig[];
  gateway?: {
    validateToken?(token: unknown, userId: number): unknown | PromiseLike<unknown>;
    getLoginData?(
      userId: number,
    ): RoomLoginProfile | null | undefined | PromiseLike<RoomLoginProfile | null | undefined>;
  };
  wallet: { load(session: RoomLoginSession): unknown | PromiseLike<unknown> };
  sessionRenewal?: Pick<
    ReturnType<typeof import("./core/session-renewal").createSessionRenewal>,
    "tick"
  >;
  registry: { getTable(roomId: number, agentId: number): { roomType?: number } | null };
  findConfig: typeof import("./registry").findConfig;
  log: { error(...values: unknown[]): void; info?(...values: unknown[]): void };
}
export interface RoomLoginContext {
  runtime: GameRuntime;
  sessions: Pick<
    ReturnType<typeof import("./session-control").createSessionControl>,
    "begin" | "identity" | "beginAttempt" | "accept"
  >;
  gameOf(roomType: number): { kind: GameKind } | null | undefined;
  hundredOwner(agentId: number): Promise<GameServerNode>;
  assertHundredAgentOwner: typeof import("../../shared/game-server-routing").assertHundredAgentOwner;
  gameServerForRoom: typeof import("../../shared/game-server-routing").gameServerForRoom;
  gameServerSlot: typeof import("../../shared/game-server-routing").gameServerSlot;
  PUSH: Pick<typeof import("./messages").PUSH, "ROOM_LOGIN">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
}

export interface RoomEntrySession extends MessageSession {
  roomHydrating?: boolean;
  openHundredGame?: unknown;
  hasJoined?: boolean;
}
export interface RoomEntryTable extends DepartureTable {
  members?: Pick<import("../../shared/types").RoomMember, "uid" | "disconnected" | "bot">[];
  agentId?: number;
  playMode?: number;
  phase?: string;
  standby?: boolean;
}
export interface RoomEntryPayload {
  roomId?: unknown;
  roomType?: unknown;
  openHundredGame?: unknown;
  changeRoom?: unknown;
}
export type RoomEntryGame = DepartureGame & Pick<CatalogGame, "kind" | "onJoin" | "onLoginRoom">;
export interface RoomEntryRuntime {
  registry: {
    getTable(roomId: number | undefined, agentId?: number, gameId?: string): RoomEntryTable | null;
  };
}
export interface RoomEntryContext {
  runtime: GameRuntime;
  SEND: Pick<
    typeof import("./messages").SEND,
    "LOGIN_ROOM" | "SEND_JOIN_ROOM" | "SEND_LEVEL_OUT"
  >;
  PUSH: Pick<
    typeof import("./messages").PUSH,
    "ROOM_DISSMISS" | "DZPK_PUSH_BLOCKCHAIN_NOTIFY" | "USER_LOGIN_KICKOUT"
  >;
  sessions: Pick<
    ReturnType<typeof import("./session-control").createSessionControl>,
    "promote" | "updateRoom"
  >;
  gameOf(roomType: number, table?: object): RoomEntryGame | null | undefined;
  ctxOf(
    socket: MessageSocket,
    session: RoomEntrySession,
    table: RoomEntryTable,
    body?: unknown,
  ): GameContext<RoomState>;
  lifecycle: Pick<typeof import("./core/room/lifecycle"), "isExpired">;
  fair: Pick<typeof import("./core/fair/fair-code"), "currentFairCode">;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index").walletOf>, "checkCashEntry" | "prepareEntry">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./core/history/player-panel").createPlayerPanel>>,
    "syncRoomBots"
  >;
  pool: Pick<ReturnType<typeof import("./core/room/pool").createRoomPool>, "expand">;
  ensureTable(roomId: number, roomType: number, agentId?: number): RoomState | null;
  expireRoom(table: RoomState): Promise<unknown>;
  finishPendingJoin(session: DepartureSession): Promise<unknown>;
  finishPendingLeave(session: DepartureSession): Promise<unknown>;
  rejectSeatedExit(
    socket: MessageSocket,
    session: RoomEntrySession,
    table: RoomEntryTable,
    game: DepartureGame | null | undefined,
  ): unknown;
  leaveTable(
    socket: MessageSocket,
    session: RoomEntrySession,
    table: DepartureTable,
    game: DepartureGame | null | undefined,
  ): Promise<unknown>;
  sendLeaveResult(socket: MessageSocket, session: RoomEntrySession): unknown;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  pushPoint(socket: MessageSocket, session: RoomEntrySession): unknown;
  persist(session: RoomEntrySession): Promise<unknown>;
  processTableMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}

export interface DepartureTable {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
}
export interface DepartureLedger {
  table: DepartureTable;
  detached: boolean;
  credited: boolean;
  persisted: boolean;
  cash: number;
}
export interface DepartureSession extends WalletSession {
  roomId?: number;
  gameId?: string;
  inRoom?: boolean;
  roomJoinTask?: PromiseLike<unknown>;
  leaveTask?: Promise<unknown>;
  roomLeave?: DepartureLedger;
}
export interface DepartureRuntime {
  leaveTaskStatus?: WeakMap<Promise<unknown>, { settled: boolean }>;
  registry: {
    session(socket: ControlSocket): DepartureSession | null;
    drop(socket: ControlSocket): unknown;
    getTable(roomId: number | undefined, agentId?: number, gameId?: string): DepartureTable | null;
  };
  wallet: {
    credit?(
      session: DepartureSession,
      amount: number,
      meta: { operation: DepartureLedger },
    ): unknown;
    persist(session: DepartureSession): unknown;
    prepareEntry?(session: WalletSession, room?: object): Promise<void>;
  };
  log?: { error?(...values: unknown[]): void };
}
export type DepartureGame = Pick<
  CatalogGame,
  "beforeLeave" | "afterRound" | "onLeave" | "onDisconnect" | "canExitRoom"
>;
export interface RoomDepartureContext {
  runtime: DepartureRuntime;
  PUSH: Pick<typeof import("./messages").PUSH, "USER_LEVEL_ROOM">;
  sessions: {
    updateRoom(session: DepartureSession, table: DepartureTable): unknown;
    release(session: DepartureSession): unknown;
  };
  gameOf(roomType: number, table?: object): DepartureGame | null | undefined;
  ctxOf(
    socket: ControlSocket,
    session: DepartureSession,
    table: DepartureTable,
  ): GameContext<RoomState>;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  leaveHundred(session: DepartureSession): unknown;
  pushPoint(socket: ControlSocket, session: DepartureSession): unknown;
  persist(session: DepartureSession): unknown;
}

export interface MessageSocket extends ControlSocket {
  send(frame: string | Buffer): unknown;
}
export interface MessageSession extends ControlSession, DepartureSession {
  roomClosing?: boolean;
}
export interface MessageRuntime {
  env?: string;
  registry: { session(socket: ControlSocket): MessageSession | null };
  log: { warn?(...values: unknown[]): void; info?(...values: unknown[]): void };
}
/** Property view used by existing business branches, without asserting JSON validation. */
export interface BusinessMessagePayload
  extends
    HundredSubscriptionRequest,
    PanelRemarkRequest,
    PanelGiftRequest,
    Record<string, unknown> {
  roomId?: unknown;
  gameRoomId?: unknown;
  currentInning?: unknown;
  faceValue?: unknown;
  uid?: unknown;
  openHundredGame?: unknown;
  changeRoom?: unknown;
  opType?: unknown;
  setType?: unknown;
}
export interface MessageProcessingContext {
  runtime: GameRuntime;
  sessions: Pick<
    ReturnType<typeof import("./session-control").createSessionControl>,
    "socketState" | "verify"
  >;
  codec: Pick<typeof import("./codec"), "decodeFrame">;
  SEND: Pick<
    typeof import("./messages").SEND,
    "PING" | "ROOM_PING" | "ROOM_LOGIN" | "SEND_JOIN_ROOM"
  >;
  PUSH: Pick<typeof import("./messages").PUSH, "PING" | "ROOM_PING">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  internalRoomPool: ReturnType<
    typeof import("./core/room/pool").createRoomQuery
  >["internalRoomPool"];
  tournament: Pick<
    Awaited<ReturnType<typeof import("./core/tournament/control").createTournamentControl>>,
    "handle"
  >;
  roomLogin: ReturnType<typeof import("./session-control").createRoomLogin>;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index").walletOf>, "refreshCarry">;
  finishPendingJoin(session: DepartureSession): Promise<unknown>;
  processGameMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}

export interface RequestDispatchRuntime {
  log?: { warn?(...values: unknown[]): void };
  env?: string;
  scratchTickets?: { authoritative?: unknown };
  cashRequestAdmission?: { pending: number };
  wallet: { authoritative?: unknown; run(work: () => unknown, runtime: object, scope?: "entry"): unknown };
  bus?: { gameSessions?: unknown };
}
export interface RequestDispatchSessions {
  socketState(socket: ControlSocket): ControlSocketState;
  withSession<T>(socket: ControlSocket, work: () => T | PromiseLike<T>): Promise<T | false>;
  serialize<T>(socket: ControlSocket, work: () => T | PromiseLike<T>): T | PromiseLike<T>;
}
/** Framing and business parsing remain at the original codec/handler boundary. */
export interface RequestDispatchContext {
  runtime: RequestDispatchRuntime;
  sessions: RequestDispatchSessions;
  codec: Pick<typeof import("./codec"), "MAX_FRAME_BYTES">;
  SEND: Pick<typeof import("./messages").SEND, "PING" | "ROOM_PING" | "ROOM_LOGIN">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  processMessage(socket: ControlSocket, data: unknown, receivedWindow: number): unknown;
  closeSession(socket: ControlSocket): unknown;
}

export interface TableMessageTable extends RoomEntryTable {
  mtt?: { fault?: unknown };
  fairPersistence?: FairPersistence;
}
export interface TableMessageSession extends MessageSession {
  roomHydrating?: boolean;
}
export interface TableMessageError {
  status?: unknown;
  message?: unknown;
}
export type TableMessageGame = DepartureGame &
  Pick<CatalogGame, "kind" | "onMessage" | "onLoginRoom">;
export interface TableMessageRuntime {
  env?: string;
  registry: {
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): TableMessageTable | null;
  };
}
export interface TableMessageContext {
  quickChange?: ReturnType<typeof import("./core/seat/quick-change").createQuickChange>["request"];
  runtime: GameRuntime;
  SEND: typeof import("./messages").SEND;
  PUSH: typeof import("./messages").PUSH;
  gameOf(roomType: number, table?: object): TableMessageGame | null | undefined;
  ctxOf(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    body?: unknown,
  ): GameContext<RoomState>;
  tableIo(table: RoomState): TableIO;
  lifecycle: Pick<typeof import("./core/room/lifecycle"), "isExpired">;
  fair: Pick<typeof import("./core/fair/fair-code"), "flushFairProof">;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index").walletOf>, "guardCashTable">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./core/history/player-panel").createPlayerPanel>>,
    "profile" | "quota" | "remark" | "gift"
  >;
  seatView: Pick<typeof import("./core/seat/view"), "restoreSeatRequest">;
  pool: Pick<ReturnType<typeof import("./core/room/pool").createRoomPool>, "expand">;
  expireRoom(table: RoomState): Promise<unknown>;
  rejectSeatedExit(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    game: DepartureGame | null | undefined,
  ): unknown;
  leaveTable(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    game: DepartureGame | null | undefined,
  ): Promise<unknown>;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  pushPoint(socket: MessageSocket, session: TableMessageSession): unknown;
  sendWalletPoint(socket: MessageSocket, session: TableMessageSession): unknown;
  persist(session: TableMessageSession): Promise<unknown>;
}
