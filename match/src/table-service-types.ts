import type { TournamentPaymentPlan } from "../../shared/tournament-payment-types.ts";
import type {
  ServiceConfig,
  GameRuntime,
  GameServerNode,
  RedisCommands,
} from "../../shared/types.ts";
import type { TournamentBlindLevel } from "../../shared/tournament-blinds-types.ts";
import type { TournamentClock as SharedTournamentClock } from "../../shared/tournament-blinds-types.ts";
export type { TournamentBlindLevel } from "../../shared/tournament-blinds-types.ts";
import type { FinanceGameRoute } from "../../shared/rpc/game-routes.ts";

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
  hotVersion?: string | number;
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
export interface TournamentControlExports {
  requestControl<T = Record<string, unknown>>(
    address: string,
    secret: string,
    payload: unknown,
  ): Promise<T>;
  controlError(status: unknown, message: string): Error;
}
export interface TournamentRoutingExports {
  normalizeGameServers(
    config?: ServiceConfig,
  ): readonly Readonly<import("../../shared/types.ts").GameServerNode>[];
  selectGameServer(
    config: ServiceConfig,
    key: string,
  ): Readonly<import("../../shared/types.ts").GameServerNode>;
}
export interface TournamentBlindExports {
  normalizeTournamentLevels(levels: unknown): TournamentBlindLevel[];
}
export interface TournamentDistributedExports {
  createDistributedTournamentTables(
    runtime: GameRuntime & { config: ServiceConfig },
    options: {
      requestControl: TournamentControlExports["requestControl"];
      blindPlan: (row: TournamentTableRow) => Promise<TournamentBlindLevel[]>;
    },
  ): DistributedTournamentTablesService;
}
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
  levels: import("../../shared/tournament-blinds-types.ts").TournamentBlindLevel[];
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
