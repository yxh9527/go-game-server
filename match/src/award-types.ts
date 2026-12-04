import type { TournamentTableRow, TournamentTablesService } from "./table-service-types.ts";
import type {
  MatchPaymentAuthority,
  MatchPaymentReceipt,
  MatchAwardPlan,
} from "./registration-types.ts";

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
