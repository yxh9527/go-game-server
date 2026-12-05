import type { RoomState } from "../../../../shared/types";
import type { GameContext } from "../game-types";

export interface SmartUser {
  userId: number;
  agentId: number;
  currency?: string;
}
export interface SmartRequest extends Record<string, unknown> {
  action?: unknown;
  roomType?: unknown;
  strategy?: unknown;
  roomId?: unknown;
  areaId?: unknown;
  betAmount?: unknown;
  stopCountLimit?: unknown;
  takeProfit?: unknown;
  stopLoss?: unknown;
  requestId?: unknown;
  taskId?: unknown;
}
export interface SmartAttempt {
  roundId: string;
  agent: number;
  gameId: number;
  level: number;
  inning: number;
  attemptId: string;
  areaId: number;
}
export interface SmartControl extends Record<string, unknown> {
  revision: number;
  stopRequested?: unknown;
}
/** Existing task provider contract, not a validator for arbitrary stored JSON. */
export interface SmartTaskData extends SmartUser {
  taskId: string;
  instanceId: string;
  roomId: number;
  roomType: number;
  areaId: number;
  betAmount: number;
  stopCountLimit: number;
  takeProfit: number;
  stopLoss: number;
  strategy: "FIXED";
  executionProtocol: number;
  stopByCountEnabled: boolean;
  createdAt: number;
  version: number;
  status: "running" | "stopped";
  completedCount: number;
  profit: number;
  totalBetAmount: number;
  winCount: number;
  loseCount: number;
  profitTrend: number[];
  stopping?: boolean;
  stopReason?: string;
  deleted?: boolean;
  pendingInning?: number;
  activeAttempt?: SmartAttempt;
  lastSettledInning?: number;
  control?: SmartControl;
  resolvedAt?: unknown;
}
export interface SmartTask extends SmartTaskData, Record<string, unknown> {}
export type SmartProjection = Omit<SmartTaskData, "status"> &
  Record<string, unknown> & { status: "running" | "stopped" | "stopping"; executionLocal: boolean };
export interface SmartCommandResult {
  code?: number;
  taskId?: string;
  taskDetail?: SmartProjection;
  myTasks?: SmartProjection[];
}
export interface SmartReceipt {
  stored?: unknown;
  task?: SmartTask | null;
}
export interface SmartRpcResults {
  save: SmartReceipt;
  list: unknown;
  readMany: unknown;
  begin: SmartReceipt;
  resolve: SmartReceipt;
  control: SmartReceipt;
}
export interface SmartGateway {
  smartTask<A extends keyof SmartRpcResults>(
    action: A,
    input: unknown,
  ): Promise<SmartRpcResults[A]>;
}
export interface SmartState {
  instance: string;
  tasks: Map<string, SmartTask>;
  pending: Map<string, SmartTask>;
  retired?: Map<string, { at: number; version: number }>;
  prunedAt?: number;
  writeTask?: Promise<void> | null;
  retentionInitialized?: boolean;
}
export interface SmartSession {
  userId?: number;
  agentId?: number;
  authenticated?: boolean;
  superseded?: boolean;
  inRoom?: boolean;
  hundredInRoom?: boolean;
  hundredRoomIds?: Set<number>;
}
export interface SmartResult {
  uid?: unknown;
  score: number;
}
export interface SmartRecordExtra extends Record<string, unknown> {
  inning?: unknown;
}
export type SmartRecord = (results: SmartResult[], extra?: SmartRecordExtra) => unknown;
export interface SmartTable {
  roomId: number;
  roomType: number;
  agentId?: number;
  inning: number;
  state?: unknown;
  closing?: boolean;
  hundredCycleTask?: unknown;
  smartTasks?: Map<string, SmartTask>;
  recordUserCenter?: SmartRecord;
  playerBets: Map<number, unknown[]>;
  smartControlRead?: { at: number; ok: boolean } | null;
}
export type SmartSetTable = (
  roomId: number,
  table: SmartTable,
  agentId?: number,
  gameId?: string,
) => SmartTable;
export interface SmartRuntime {
  env?: string;
  clock?: () => number;
  smartBetState?: SmartState;
  gateway?: SmartGateway;
  rpc?: { gateway?: SmartGateway };
  log: { error(...values: unknown[]): void };
  registry: {
    tables: Map<unknown, SmartTable>;
    sessions: Map<unknown, SmartSession>;
    setTable: SmartSetTable;
    getTable(roomId: number, agentId: number, gameId: string): SmartTable | null;
  };
  wallet?: {
    deliver?(work: () => unknown): unknown;
    lotteryFor?(table: SmartTable):
      | {
          identity(
            table: SmartTable,
            round: object,
          ): { roundId: string; agent: number; gameId: number; level: number };
        }
      | null
      | undefined;
  };
}
export interface SmartBetPolicy {
  readonly strategy: SmartTaskData["strategy"];
  allows(table: RoomState, areaId: number, amount: number): boolean;
  isOpen(table: RoomState): boolean;
  place(ctx: GameContext, areaId: number, amount: number): boolean;
}
export interface SmartGame {
  id: string;
  readonly smartBet?: SmartBetPolicy;
}
export type SmartGameOf = (roomType: number, table?: object) => SmartGame | null | undefined;
