import type { GameRuntime } from "../../shared/types.ts";
import type {
  TournamentChargePlan,
  TournamentChargeReceipt,
  TournamentPaymentPlan,
} from "../../shared/tournament-payment-types.ts";
import type {
  TournamentRegistrationRow,
  TournamentRegistrationClock,
} from "../../shared/tournament-blinds-types.ts";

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
