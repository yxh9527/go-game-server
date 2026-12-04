import type { MatchLifecycleRow, MatchLifecycleError } from "./lifecycle-types.ts";
import type { MatchManagementState } from "./management-types.ts";
import type { MatchSchedule, ScheduleSlot } from "./schedule.ts";
import type { tournamentSnapshot } from "../../shared/tournament-snapshot.ts";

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
export interface MatchPreparedTemplate extends Record<string, unknown> {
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
  matches: { prepare(body: Record<string, unknown>): Promise<MatchPreparedTemplate> };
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
