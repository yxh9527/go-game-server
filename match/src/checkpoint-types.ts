import type { TournamentTableRow, TournamentTablesService } from "./table-service-types.ts";
import type { TournamentClock } from "../../shared/tournament-blinds-types.ts";
import type { MatchPaymentEntry, MatchRegistrationState } from "./registration-types.ts";
import type { TournamentEliminationOrder } from "../../shared/tournament-projection-types.ts";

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
