import type {
  MatchCheckpointRow,
  MatchCheckpointState,
  MatchCheckpointTable,
  MatchCheckpointResponse,
} from "./checkpoint-types.ts";
import type { MatchPaymentEntry } from "./registration-types.ts";
import type { MatchPrize } from "./award-types.ts";
import type { TournamentTermination } from "../../shared/tournament-projection-types.ts";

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
