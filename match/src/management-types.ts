import type {
  MatchLifecycleRow,
  MatchLifecycleState,
  MatchLifecycleResponse,
  MatchStartContext,
} from "./lifecycle-types.ts";
import type { MatchPaymentEntry } from "./registration-types.ts";
import type { TournamentTermination } from "../../shared/tournament-projection-types.ts";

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
export type MatchManagementView = ReturnType<typeof import("./admin-match.ts").adminMatch>;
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
