import type {
  TournamentPaymentPlan,
  TournamentChargePlan,
  TournamentChargeReceipt,
  TournamentPaymentAuthority,
} from "../../shared/tournament-payment-types";
import type {
  ServiceConfig,
  GameRuntime,
  GameServerNode,
  RedisCommands,
  Environment,
} from "../../shared/types";
import type {
  TournamentBlindLevel,
  TournamentClock as SharedTournamentClock,
  TournamentRegistrationRow,
  TournamentRegistrationClock,
  TournamentClock,
} from "../../shared/tournament-blinds-types";
import type { FinanceGameRoute } from "../../shared/rpc/game-routes";
import type {
  TournamentEliminationOrder,
  TournamentTermination,
  TournamentAdminActor,
} from "../../shared/tournament-projection-types";
import type { MatchSchedule, ScheduleSlot } from "./schedule";
import type { tournamentSnapshot } from "../../shared/tournament-snapshot";
import type { UserCenterSource } from "../../shared/user-center-types";
import type { Application, Request, Response, NextFunction, RequestHandler } from "express";
import type { TournamentScheduler } from "./scheduler-loop";
import type { RoutingRuntime } from "../../shared/game-server-routing-types";

// Meta
export type MatchMetaInput = Readonly<Record<string, unknown>>;
export interface MatchMetaRow extends Record<string, unknown> {
  id: number;
}
export interface MatchTicketFields {
  name: string;
  price: number;
  currency: unknown;
  match_id: number;
  num: number;
  remain: number;
}
export interface MatchTicketIssue extends Record<string, unknown> {
  id: unknown;
  userId: number;
  count: number;
  agentId: number;
  requestId: string;
}
/** Existing storage response contracts; the service does not validate all
 * returned fields or reinterpret arbitrary issuance receipts. */
export interface MatchMetaStore {
  listTickets(): Promise<MatchMetaRow[]>;
  insertTicket(row: MatchMetaInput): Promise<MatchMetaRow>;
  updateTicket(id: unknown, row: MatchMetaInput): Promise<MatchMetaRow | null>;
  deleteTicket(id: unknown): Promise<unknown>;
  issueTickets(request: MatchTicketIssue): Promise<unknown>;
  listRates(): Promise<MatchMetaRow[]>;
  upsertRate(row: MatchMetaInput): Promise<MatchMetaRow>;
  listAwards(): Promise<MatchMetaRow[]>;
  getAward(id: unknown): Promise<MatchMetaRow | null>;
  insertAward(row: MatchMetaInput): Promise<MatchMetaRow>;
  updateAward(id: unknown, row: MatchMetaInput): Promise<MatchMetaRow | null>;
  listBlinds(): Promise<MatchMetaRow[]>;
  insertBlinds(row: MatchMetaInput): Promise<MatchMetaRow>;
  updateBlinds(id: unknown, row: MatchMetaInput): Promise<MatchMetaRow | null>;
  deleteBlinds(id: unknown): Promise<MatchMetaRow | null>;
  listMatches(): Promise<MatchMetaRow[]>;
}
export interface MatchMetaRuntime {
  env?: string;
  store: MatchMetaStore;
  bus?: { publish(channel: string, message: string): Promise<unknown> };
  rpc?: { gateway?: { getLoginData(userId: number): Promise<{ agentId?: unknown } | null> } };
  tournamentMemory?: { schedules?: ReadonlyMap<unknown, { payload?: unknown }> };
}

// Match
export type MatchInput = Readonly<Record<string, unknown>>;
export type MatchNumberField =
  | "register_gold"
  | "service_gold"
  | "register_ticket"
  | "init_point"
  | "min_player"
  | "max_player"
  | "delay_register_level"
  | "delay_register_time"
  | "rebuy_time";
export type MatchPreparedTemplate = Record<string, unknown> &
  Record<MatchNumberField, number> & {
    agent_id: number;
    refund_service_fee: 1;
    start_time?: number;
    // The original code defaults these values without validating their shape.
    currency: unknown;
    game_type: unknown;
    room_type: unknown;
    force_show_card: unknown;
    state?: unknown;
    award_json?: unknown;
  };
/** Stored records follow the original data-center contract. Reading a row does
 * not rerun preparation or normalize its historic fields. */
export interface MatchServiceRow extends Record<string, unknown> {
  id: number;
}
export interface MatchTemplateStore {
  listMatches(): Promise<MatchServiceRow[]>;
  getMatch(id: unknown): Promise<MatchServiceRow | null>;
  getAward(id: unknown): Promise<{ detail?: unknown } | null>;
  insertMatch(row: MatchInput): Promise<MatchServiceRow>;
  updateMatch(id: unknown, patch: MatchInput): Promise<MatchServiceRow | null>;
}
export interface MatchTemplateRuntime {
  env?: string;
  clock?: () => number;
  store: MatchTemplateStore;
  bus: { publish(channel: string, payload: string): Promise<unknown> };
}

// Table service
export type { TournamentBlindLevel } from "../../shared/tournament-blinds-types";

export interface TournamentTableRow extends Record<string, unknown> {
  id: number;
  agent_id?: number | string;
  blinds_id?: number | string;
  small_blind?: number;
  big_blind?: number;
  increase_bind_time?: number | string;
  init_point?: number | string;
  force_show_card?: number | string;
  currency?: string;
  championship_name?: string;
  rebuy_time?: number | string;
  delay_register_level?: number | string;
  delay_register_time?: number | string;
}
export interface TournamentTablePlayer {
  userId: number;
  name: string;
  avatar?: unknown;
  points: number;
}
export interface TournamentPauseCommand {
  paused: boolean;
  pauseVersion?: number;
  [field: string]: unknown;
}
export interface TournamentTablePlacement extends Record<string, unknown> {
  room_id: number;
  room_index: number;
  gameServerId: string;
  players: number[];
  player_nums?: number;
  public_ws_url?: string;
  domain?: string;
}
export interface TournamentPlacementList extends Array<TournamentTablePlacement> {
  gameServerId?: string;
  processId?: string;
}
export interface TournamentPlayerResult extends Record<string, unknown> {
  uid: number;
  point: number;
  roomId: number;
}
export interface TournamentClockSnapshot extends Record<string, unknown> {
  pauseRequested: boolean;
  pauseAt: number | null;
  pauseVersion: number;
  registrationDelayMs: number;
  restUntil: number;
  waitingForRest: boolean;
  autoPauseIndex: number | null;
  completedPauseIndex: number;
  bigBlind?: number;
}
export interface TournamentTableSnapshot extends Record<string, unknown> {
  distributed: boolean;
  gameServerId: string;
  processId?: string;
  revision: number;
  tables: TournamentTablePlacement[];
  players: TournamentPlayerResult[];
  finished: boolean;
  waitingForReentry: boolean;
  clock: TournamentClockSnapshot;
  ready: boolean;
}
export interface TournamentTableResponse extends Record<string, unknown> {
  distributed?: boolean;
  gameServerId?: string;
  processId?: string;
  revision?: number;
  tables?: TournamentTablePlacement[];
  players?: ({ uid: number; point: number; roomId?: number } & Record<string, unknown>)[];
  finished?: boolean;
  waitingForReentry?: boolean;
  clock?: TournamentClockSnapshot;
  ready?: boolean;
  released?: boolean;
  invalidated?: boolean;
  acknowledged?: boolean;
}
export interface TournamentTableRuntime {
  env?: string;
  config?: ServiceConfig & {
    match_control_secret?: string;
    game_server_directory?: boolean;
    distributed_tournaments?: boolean;
  };
  store?: { listBlinds(): Promise<{ id?: unknown; data?: string }[]> };
}
export type TournamentBlindInput = unknown[];
export interface TournamentTablesService {
  request?(
    action: string,
    row: TournamentTableRow,
    more?: Record<string, unknown>,
    instanceId?: string,
  ): Promise<TournamentTableResponse>;
  blindPlan?(row: TournamentTableRow): Promise<TournamentBlindLevel[]>;
  start(
    row: TournamentTableRow,
    players: TournamentTablePlayer[],
    frozenLevels?: TournamentBlindInput,
  ): Promise<TournamentPlacementList | undefined>;
  status(row: TournamentTableRow, instanceId?: string): Promise<TournamentTableResponse>;
  pause(
    row: TournamentTableRow,
    command: TournamentPauseCommand,
    instanceId?: string,
  ): Promise<TournamentTableResponse>;
  advance(
    row: TournamentTableRow,
    checkpoint: DistributedCheckpoint,
    instanceId?: string,
  ): Promise<TournamentTableResponse>;
  awards(
    row: TournamentTableRow,
    results: unknown[],
    instanceId?: string,
  ): Promise<TournamentTableResponse>;
  cleanup(row: TournamentTableRow, instanceId?: string): Promise<TournamentTableResponse>;
  invalidate(row: TournamentTableRow, instanceId?: string): Promise<TournamentTableResponse>;
  release?(row: TournamentTableRow): Promise<void>;
}
export type TournamentTablePaymentPlan = TournamentPaymentPlan;
export interface DistributedPlayer {
  uid: number;
  point: number;
  name?: string;
  icon?: unknown;
  [field: string]: unknown;
}
export interface DistributedPlacement extends Record<string, unknown> {
  room_id: number;
  room_index: number;
  gameServerId: string;
  players: DistributedPlayer[];
  public_ws_url?: string;
  domain?: string;
}
export interface DistributedPublicTable extends Record<string, unknown> {
  room_id: number;
  room_index: number;
  gameServerId: string;
  players: number[];
  player_nums: number;
}
export interface DistributedPlacementList extends Array<TournamentTablePlacement> {
  gameServerId?: string;
  processId?: string;
}
export interface DistributedClock extends SharedTournamentClock, Record<string, unknown> {}
export interface DistributedMatchConfig extends Record<string, unknown> {
  initPoint: number;
  forceShowCard: boolean;
  currency: string;
  name: string;
  levels: import("../../shared/tournament-blinds-types").TournamentBlindLevel[];
  startedAt: number;
  rebuyLimit: number;
  lateLevel: number;
  lateSeconds: number;
}
export interface DistributedNodeState extends Record<string, unknown> {
  processId?: string;
}
export interface DistributedAdmission extends DistributedPlayer {
  reentry?: boolean;
  reentryNumber?: number;
  key?: string;
}
export interface DistributedCheckpoint extends Record<string, unknown> {
  revision: number;
  admissions?: DistributedAdmission[];
}
export interface DistributedPendingCheckpoint extends Record<string, unknown> {
  version: number;
  tables: DistributedPlacement[];
  finished: boolean;
  waitingForReentry: boolean;
  digest: string;
  roster: number[];
  reentries: Record<number, number>;
}
export interface DistributedTournamentPlan extends Record<string, unknown> {
  agentId: number;
  matchId: number;
  controlVersion: number;
  processId: string;
  rosterDigest: string;
  roster: number[];
  config: DistributedMatchConfig;
  tables: DistributedPlacement[];
  clock: DistributedClock;
  revision: number;
  nodes: Record<string, DistributedNodeState>;
  reentries: Record<number, number>;
  phase: string;
  finished?: boolean;
  waitingForReentry?: boolean;
  pauseVersion?: number;
  initialRelease?: boolean;
  pending?: DistributedPendingCheckpoint;
  releasePending?: DistributedPendingCheckpoint;
  releasedAt?: number;
}
export interface DistributedRemotePlayer extends DistributedPlayer {
  roomId?: number;
}
export interface DistributedRemoteTable extends Record<string, unknown> {
  room_id?: number;
  players?: DistributedPlayer[];
  handActive?: boolean;
  phase: string;
  startAt: number;
  closed?: boolean;
}
export interface DistributedRemoteSnapshot extends Record<string, unknown> {
  players: DistributedRemotePlayer[];
  tableStates?: DistributedRemoteTable[];
  checkpointReady: boolean;
  processId?: string;
  released?: boolean;
  invalidated?: boolean;
  acknowledged?: boolean;
}
export interface DistributedTournamentTablesService extends Omit<
  TournamentTablesService,
  "request" | "blindPlan" | "start" | "release"
> {
  start(
    row: TournamentTableRow,
    players: TournamentTablePlayer[],
    frozenLevels?: TournamentBlindInput,
  ): Promise<DistributedPlacementList>;
  release(row: TournamentTableRow): Promise<void>;
}
export interface DistributedTournamentRuntime extends GameRuntime {
  config: ServiceConfig & { match_control_secret?: string };
  bus?: { redis?: RedisCommands };
  rpc?: { bus?: { redis?: RedisCommands } };
  clock?: () => number;
  gameServerDraining?: boolean;
}
export interface DistributedTournamentOptions {
  requestControl: <T = Record<string, unknown>>(
    address: string,
    secret: string,
    payload: unknown,
  ) => Promise<T>;
  blindPlan: (row: TournamentTableRow) => Promise<TournamentBlindLevel[]>;
}

// Registration
export interface MatchRegistrationUser {
  userId: number;
  agentId: number;
  name?: string;
  avatar?: unknown;
}
export interface MatchRegistrationPlan extends TournamentChargePlan {
  userId: number;
  agentId: number;
  matchId: number;
  ticketId: number;
  ticketCount: number;
}
export interface MatchAwardPlan extends TournamentPaymentPlan {
  userId: number;
  agentId: number;
  matchId: number;
  kind: string;
  amount: number;
  currency: string;
  ticketId: number;
}
/** Receiving an object does not confirm its financial fields. The original
 * entry workflow still checks key, currency, amounts and ticket ownership. */
export interface MatchPaymentReceipt extends TournamentChargeReceipt {
  refunded?: unknown;
  uncharged?: unknown;
  chargeReceipt?: unknown;
  restoredTickets?: unknown;
  kind?: unknown;
  amount?: unknown;
}
export interface MatchPaymentFailure {
  message?: unknown;
  status?: unknown;
}
export type MatchEntryStatus =
  | "pending"
  | "registered"
  | "playing"
  | "eliminated"
  | "winner"
  | "refund_pending"
  | "refunded"
  | "failed"
  | "admitted";
export interface MatchPaymentEntry extends MatchRegistrationUser {
  attempt: number;
  late: boolean;
  status: MatchEntryStatus;
  points: number;
  createdAt: number;
  plan: MatchRegistrationPlan;
  reentries?: MatchPaymentEntry[];
  reentry?: boolean;
  reentryNumber?: number;
  receipt?: MatchPaymentReceipt | null;
  refund?: MatchPaymentReceipt | null;
  lastError?: string;
  paidAt?: number;
  admittedAt?: number;
  rank?: number;
  roomId?: number;
  invalidated?: boolean;
  invalidRank?: number;
}
export interface MatchRegistrationRow extends TournamentRegistrationRow {
  id: number;
  agent_id?: unknown;
  register_gold?: unknown;
  service_gold?: unknown;
  init_point?: unknown;
  register_ticket?: unknown;
  ticket_id?: unknown;
  currency?: string;
  max_player?: unknown;
  refund_service_fee?: number;
}
export interface MatchRegistrationState {
  registrations: Record<number, MatchPaymentEntry>;
  clock?: TournamentRegistrationClock;
  manualPause?: { paused: boolean };
  frozenBlinds?: unknown;
}
/** A view of the existing transaction callback, with the original row/state
 * objects and callback result. This does not add a second repository or lock. */
export interface MatchRegistrationTransaction {
  <T>(
    id: unknown,
    work: (row: MatchRegistrationRow, state: MatchRegistrationState) => T | PromiseLike<T>,
  ): Promise<T>;
}
export interface MatchPaymentAuthority {
  charge?(plan: MatchRegistrationPlan): Promise<unknown>;
  refund?(plan: MatchRegistrationPlan, includeService?: boolean): Promise<unknown>;
  award?(plan: MatchAwardPlan): Promise<unknown>;
}
export interface DevelopmentRegistrationPayments {
  createDevMatchPayments(runtime: GameRuntime): MatchPaymentAuthority;
}
export interface MatchRegistrationPaymentContext {
  registrationTransaction: MatchRegistrationTransaction;
  payments: MatchPaymentAuthority | undefined;
  now(): number;
  registrationOpen(
    row: MatchRegistrationRow,
    entry: MatchPaymentEntry,
    clock: TournamentRegistrationClock | undefined,
    at: number,
  ): boolean;
  verifyTournamentCharge(
    plan: MatchRegistrationPlan,
    receipt: unknown,
  ): { cash: number; tickets: number };
  paymentEntry(
    state: MatchRegistrationState,
    uid: number,
    key?: string,
  ): MatchPaymentEntry | undefined;
  notify(row: MatchRegistrationRow, state: MatchRegistrationState): void;
  fail(status: number, message: string): Error & { status: number };
}

// Award
/** Award JSON has already passed the template validator. Values retain the
 * original Number conversions; this view does not validate persisted JSON. */
export interface MatchConfiguredAward {
  rank: unknown;
  items?: { kind: string; currency?: string; amount: unknown; ticketId?: unknown }[];
}
export interface MatchAwardRow extends TournamentTableRow {
  state?: unknown;
  award_json?: string;
}
export interface MatchAwardParticipant {
  userId: number;
  agentId: number;
  rank?: number;
  status: string;
}
export interface MatchPrize {
  status: "pending" | "paid" | "cancelled";
  plan: MatchAwardPlan;
  receipt?: MatchPaymentReceipt | null;
  lastError?: string;
}
export interface MatchAwardState {
  registrations: Record<number, MatchAwardParticipant>;
  prizes?: MatchPrize[];
  awardsPending?: boolean;
  awardsNotified?: boolean;
  awardsDeliveryVersion?: number;
  tablesReleased?: boolean;
  tables?: unknown[];
  gameServerInstanceId?: string;
}
export interface MatchAwardTransaction {
  <T>(
    id: unknown,
    work: (row: MatchAwardRow, state: MatchAwardState) => T | PromiseLike<T>,
  ): Promise<T>;
}
export interface MatchAwardContext {
  withMatch: MatchAwardTransaction;
  runtime: { tournamentTables?: Partial<Pick<TournamentTablesService, "awards" | "cleanup">> };
  payments: MatchPaymentAuthority | undefined;
  participant(entry: { status?: unknown }): boolean;
  validateTournamentFinalRanks(players: unknown): void;
  fail(status: number, message: string): Error & { status: number };
  notify(row: MatchAwardRow, state: MatchAwardState): void;
}

// Checkpoint
export interface MatchCheckpointRow extends TournamentTableRow {
  state?: unknown;
  end_time?: number;
  award_json?: string;
}
export interface MatchCheckpointAdmission {
  uid: number;
  name?: string;
  icon?: unknown;
  point: number;
  key: string;
  reentry?: boolean;
  reentryNumber?: number;
}
export interface MatchCheckpoint {
  revision: unknown;
  ranks: Record<string, number | undefined>;
  admissions?: MatchCheckpointAdmission[];
}
export interface MatchCheckpointPlayer {
  uid: number;
  point: number;
  roomId?: number;
  openingPoint?: unknown;
}
export interface MatchCheckpointTable extends Record<string, unknown> {
  room_id: number;
  players: number[];
}
/** Remote numbers retain the existing roster/stack validation in the workflow;
 * this transport view does not validate every possible malformed response. */
export interface MatchCheckpointResponse {
  ready?: boolean;
  clock?: TournamentClock;
  revision?: unknown;
  players?: MatchCheckpointPlayer[];
  tables?: MatchCheckpointTable[];
  finished?: boolean;
  waitingForReentry?: boolean;
}
export interface MatchCheckpointState extends MatchRegistrationState {
  checkpoint?: MatchCheckpoint;
  invalidated?: unknown;
  tables?: MatchCheckpointTable[];
  awardsPending?: boolean;
}
export interface MatchCheckpointTransaction {
  <T>(
    id: unknown,
    work: (row: MatchCheckpointRow, state: MatchCheckpointState) => T | PromiseLike<T>,
  ): Promise<T>;
}
export interface MatchCheckpointContext {
  runtime: {
    store: { getMatch(id: number): Promise<MatchCheckpointRow> };
    tournamentTables?: Partial<Pick<TournamentTablesService, "status" | "advance" | "release">>;
  };
  withMatch: MatchCheckpointTransaction;
  tableRequest(
    id: unknown,
    operation: "status" | "advance" | "release",
    row: MatchCheckpointRow,
    checkpoint?: MatchCheckpoint,
  ): Promise<MatchCheckpointResponse | null>;
  notify(row: MatchCheckpointRow, state: MatchCheckpointState): void;
  flush(id: unknown): Promise<void>;
  drain(id: unknown): Promise<void>;
  now(): number;
  participant(entry: { status?: unknown }): boolean;
  entryPayments(entry: MatchPaymentEntry | null | undefined): MatchPaymentEntry[];
  paymentEntry(
    state: MatchRegistrationState,
    uid: number,
    key?: string,
  ): MatchPaymentEntry | undefined;
  tournamentEliminationOrder: TournamentEliminationOrder;
  integrityFailure(message: string): Error;
}

// Lifecycle
export interface MatchLifecycleRow extends MatchCheckpointRow {
  min_player?: unknown;
  start_time?: unknown;
}
export interface MatchVoidRecord extends Record<string, unknown> {
  reason: string;
  at: number;
  gameServerProcessId: string;
  message: string;
  tables: MatchCheckpointTable[];
  checkpoint: MatchLifecycleState["checkpoint"] | null;
}
export interface MatchLifecycleState extends MatchCheckpointState {
  invalidated?: MatchVoidRecord;
  gameServerProcessId?: string;
  gameServerInstanceId?: string;
  startedAt?: number;
  tablesReleased?: boolean;
  cancelReason?: string;
  termination?: TournamentTermination & { at: number };
  prizes?: MatchPrize[];
  gameServerFailure?: { firstSeen: number; lastSeen: number; count: number; message: string };
}
export interface MatchLifecycleTransaction {
  <T>(
    id: unknown,
    work: (row: MatchLifecycleRow, state: MatchLifecycleState) => T | PromiseLike<T>,
  ): Promise<T>;
}
export interface MatchStartTables extends Array<MatchCheckpointTable> {
  processId?: string;
  gameServerId?: string;
}
export interface MatchLifecycleResponse extends MatchCheckpointResponse {
  gameServerId?: string;
  processId?: string;
  released?: boolean;
  invalidated?: boolean;
  rebuyLimit?: unknown;
  clock?: NonNullable<MatchCheckpointResponse["clock"]> & { pauseVersion?: number };
}
export type MatchTableOperation = "status" | "pause" | "advance" | "release";
export type MatchTableCall = (
  row: MatchLifecycleRow,
  ...args: unknown[]
) => Promise<MatchLifecycleResponse | void>;
export interface MatchLifecycleTables {
  start?(
    row: MatchLifecycleRow,
    players: MatchPaymentEntry[],
    frozenBlinds?: unknown,
  ): Promise<MatchStartTables | undefined>;
  invalidate?(row: MatchLifecycleRow, owner?: string): Promise<MatchLifecycleResponse>;
  release?(row: MatchLifecycleRow, owner?: string): Promise<void>;
  status?: MatchTableCall;
  pause?: MatchTableCall;
  advance?: MatchTableCall;
}
export interface MatchLifecycleRuntime {
  store: { getMatch(id: number): Promise<MatchLifecycleRow> };
  tournamentTables?: MatchLifecycleTables;
  log: { error(...args: unknown[]): unknown };
}
export interface MatchLifecycleError {
  message?: unknown;
  stack?: unknown;
  status?: unknown;
  reason?: unknown;
}
export interface MatchVoidContext {
  now(): number;
  notify(row: MatchLifecycleRow, state: MatchLifecycleState): void;
}
export interface MatchStartContext extends MatchVoidContext {
  withMatch: MatchLifecycleTransaction;
  runtime: MatchLifecycleRuntime;
  active(entry: { status: string }): boolean;
  fail(status: number, message: string): Error;
  voidRunningMatch(
    row: MatchLifecycleRow,
    state: MatchLifecycleState,
    reason: string,
    message: unknown,
    termination?: TournamentTermination,
  ): boolean;
  drain(id: unknown): Promise<void>;
  closeInvalidTables(id: unknown): Promise<void>;
}
export interface MatchInvalidationContext {
  withMatch: MatchLifecycleTransaction;
  runtime: MatchLifecycleRuntime;
  voidRunningMatch: MatchStartContext["voidRunningMatch"];
  flush(id: unknown): Promise<void>;
  closeInvalidTables(id: unknown): Promise<void>;
  drain(id: unknown): Promise<void>;
}
export interface MatchCleanupContext extends MatchVoidContext {
  withMatch: MatchLifecycleTransaction;
  runtime: MatchLifecycleRuntime;
}
export interface MatchTableRequestContext {
  withMatch: MatchLifecycleTransaction;
  runtime: MatchLifecycleRuntime;
  now(): number;
  failureTimeout: number;
  invalidate(id: unknown, reason: string, error: unknown): Promise<boolean>;
}

// Management
/** Pause/archive are invoked with the already authenticated scope. Terminate
 * additionally retains its original runtime actor/reason validator. */
export interface MatchManagementActor {
  agentId: number;
  kind: unknown;
}
export interface MatchManualPause extends Record<string, unknown> {
  paused: boolean;
  version: number;
  ackVersion?: number;
  at: number;
  actor: MatchManagementActor;
}
export interface MatchManagementState extends MatchLifecycleState, Record<string, unknown> {
  manualPause?: MatchManualPause;
  pauseHistory?: MatchManualPause[];
  clock?: NonNullable<MatchLifecycleState["clock"]> & { pauseVersion?: number };
  archived?: { at: number; actor: MatchManagementActor };
}
export interface MatchManagementTransaction {
  <T>(
    id: unknown,
    work: (row: MatchLifecycleRow, state: MatchManagementState) => T | PromiseLike<T>,
  ): Promise<T>;
}
export type MatchManagementView = ReturnType<typeof import("./admin-match").adminMatch>;
export interface MatchManagementContext {
  withMatch: MatchManagementTransaction;
  now(): number;
  runtime: {
    store: {
      getMatch(id: number): Promise<MatchLifecycleRow>;
      deleteMatch?(id: unknown): Promise<MatchLifecycleRow | null>;
    };
    bus: { publish(channel: string, payload: string): Promise<unknown> };
    tournamentTables?: { pause?: unknown };
  };
  notify(row: MatchLifecycleRow, state: MatchManagementState): void;
  fail(status: number, message: string): Error & { status: number };
  flush(id: unknown): Promise<void>;
  drain(id: unknown): Promise<void>;
  syncPause(id: unknown): Promise<void>;
  closeInvalidTables(id: unknown): Promise<void>;
  tableRequest(
    id: unknown,
    operation: "pause",
    row: MatchLifecycleRow,
    command: { paused: boolean; pauseVersion: number },
  ): Promise<MatchLifecycleResponse | null>;
  adminMatch(row: MatchLifecycleRow, state: MatchManagementState, at: number): MatchManagementView;
  terminationRequest(scope: unknown, reason: unknown): TournamentTermination;
  authorized(row: MatchLifecycleRow, user: { agentId: number }): void;
  voidRunningMatch: MatchStartContext["voidRunningMatch"];
  entryPayments(entry: MatchPaymentEntry | null | undefined): MatchPaymentEntry[];
  processEntry(id: unknown, uid: number, key?: string): Promise<unknown>;
}

// Orchestration
export interface MatchOutboxEvent {
  id: number;
  event: string;
  data: string;
}
export interface MatchOrchestrationRow extends MatchLifecycleRow {
  current_player?: number;
  current_live_player?: number;
}
export interface MatchOrchestrationState extends MatchManagementState {
  seq?: number;
  outbox: MatchOutboxEvent[];
  announced?: boolean;
  lastBroadcastAt?: number;
}
export interface MatchOrchestrationDocument {
  row: MatchOrchestrationRow;
  state: MatchOrchestrationState;
}
export type MatchOrchestrationWork<T> = (
  row: MatchOrchestrationRow,
  state: MatchOrchestrationState,
) => T | PromiseLike<T>;
export interface MatchOrchestrationTransaction {
  <T>(id: unknown, work: MatchOrchestrationWork<T>): Promise<T>;
}
export interface MatchScheduleRow extends MatchSchedule, Record<string, unknown> {
  agent_id: unknown;
  enabled: unknown;
  payload: string;
}
export interface MatchScheduleInput extends Record<string, unknown> {
  match?: Record<string, unknown>;
}
export interface MatchScheduleDraft extends Record<string, unknown> {
  agent_id: number;
  schedule_kind: unknown;
  timezone: unknown;
  daily_time: unknown;
  start_time: number;
  enabled: number;
  payload?: string;
}
export interface MatchScheduleTemplate extends Record<string, unknown> {
  state?: unknown;
}
/** The existing repository owns transaction and occurrence uniqueness. These
 * document views interpret its persisted business state, not arbitrary JSON. */
export interface MatchOrchestrationRepository {
  withMatch<T>(
    id: unknown,
    work: (document: MatchOrchestrationDocument) => T | PromiseLike<T>,
  ): Promise<T | null>;
  readMatch(id: unknown): Promise<MatchOrchestrationDocument | null>;
  listSchedules(): Promise<MatchScheduleRow[]>;
  saveSchedule(id: unknown, row: MatchScheduleDraft): Promise<MatchScheduleRow>;
  ensureOccurrence(
    schedule: MatchScheduleRow,
    slot: ScheduleSlot,
    row: Record<string, unknown>,
  ): Promise<MatchOrchestrationRow | null>;
}
export interface MatchTransactionContext {
  repo: MatchOrchestrationRepository;
  fail(status: number, message: string): Error;
}
export interface MatchNotifyContext {
  tournamentSnapshot: typeof tournamentSnapshot;
}
export interface MatchFlushContext {
  withMatch: MatchOrchestrationTransaction;
  runtime: { bus: { publish(channel: string, message: string): Promise<unknown> } };
}
export interface MatchSaveScheduleContext {
  repo: MatchOrchestrationRepository;
  amount(value: unknown, name: string): number;
  now(): number;
  matches: { prepare(body: Record<string, unknown>): Promise<MatchScheduleTemplate> };
  scheduleSlot(schedule: MatchSchedule, at: number, nextDay?: boolean): ScheduleSlot;
  fail(status: number, message: string): Error;
}
export interface MatchTickContext {
  repo: MatchOrchestrationRepository;
  runtime: {
    store: { listMatches(): Promise<MatchOrchestrationRow[]> };
    log: { error(...args: unknown[]): unknown };
  };
  now(): number;
  scheduleSlot: MatchSaveScheduleContext["scheduleSlot"];
  withMatch: MatchOrchestrationTransaction;
  notify(row: MatchOrchestrationRow, state: MatchOrchestrationState): void;
  start(id: unknown): Promise<void>;
  syncPause(id: unknown): Promise<void>;
  poll(id: unknown): Promise<void>;
  drain(id: unknown): Promise<void>;
  awards(id: unknown): Promise<void>;
  closeInvalidTables(id: unknown): Promise<void>;
  flush(id: unknown): Promise<void>;
  invalidate(id: unknown, reason: string, error: MatchLifecycleError): Promise<boolean>;
}

// Tournament service
export interface MatchIdentifyInput {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
}
export interface MatchHistoryInput extends Record<string, unknown> {
  kind?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  roomId?: unknown;
}
export interface MatchHistoryScope extends Record<string, unknown> {
  userId: number;
  agentId: number;
  currency: string;
}
/** These are existing gateway capabilities. The business keeps its original
 * identity and range checks; this is not a new decoder for remote JSON. */
export interface MatchPlayerGateway {
  authenticate(token: string, uid: number): Promise<{ success: unknown; userId: unknown }>;
  getLoginData(uid: number): Promise<{
    agentId?: unknown;
    userName?: string;
    avatar?: unknown;
    currency?: string | { symbol?: string };
  }>;
  getUserCenter(scope: MatchHistoryScope): Promise<UserCenterSource>;
}
export interface MatchMainRuntime {
  env?: Environment;
  clock?: () => number;
  config?: { tournament_failure_timeout_ms?: unknown };
  store: {
    listMatches(): Promise<MatchOrchestrationRow[]>;
    getMatch(id: number): Promise<MatchOrchestrationRow | null>;
  };
  rpc: { gateway: MatchPlayerGateway; common?: Partial<TournamentPaymentAuthority> };
  matchPayments?: MatchPaymentAuthority;
  tournamentTables?: TournamentTablesService;
}

// Http
export interface MatchHttpBody extends Record<string, unknown> {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
  query?: MatchHistoryInput | null;
  match?: Record<string, unknown>;
}
export type MatchHttpRequest = Request<
  Record<string, string>,
  unknown,
  MatchHttpBody,
  Record<string, unknown>
> & {
  adminAgentId?: number;
  adminScope?: TournamentAdminActor;
  adminMatch?: MatchServiceRow;
};
export type MatchRouteWork = (
  request: MatchHttpRequest,
  response: Response<unknown>,
  next: NextFunction,
) => unknown;
export type MatchRouteHandler = RequestHandler<
  Record<string, string>,
  unknown,
  MatchHttpBody,
  Record<string, unknown>
>;
export interface MatchHttpRuntime {
  env?: Environment;
  config: { tournament_scheduler?: unknown };
  bus?: { redis?: RedisCommands };
  rpc?: { bus?: { redis?: RedisCommands } };
  store: {
    listMatches?: unknown;
    listAwards(): Promise<unknown[]>;
    listBlinds(): Promise<unknown[]>;
  };
  log: { error(...args: unknown[]): void };
  tournamentTables?: TournamentTablesService;
  tournamentLoop?: TournamentScheduler;
}
export interface MatchAppExports {
  createApp(runtime: import("../../shared/types").GameRuntime): Promise<Application>;
}
export type MatchRoutingRuntime = RoutingRuntime;
export interface MatchHttpError {
  status?: unknown;
  message?: unknown;
}
