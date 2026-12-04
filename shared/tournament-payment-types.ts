export interface TournamentPaymentPlan extends Record<string, unknown> {
  key: string;
}
export interface TournamentChargePlan extends TournamentPaymentPlan {
  gold: number;
  service: number;
  total: number;
  currency: string;
  ticketId?: number;
  ticketCount?: number;
  ticketCredit?: boolean;
  ticketOnly?: boolean;
}
export type TournamentPaymentOperation = "charge" | "refund" | "award" | "query";
/** The payment adapter does not validate receipts; the caller's original
 * amount/identity checks remain responsible for interpreting results. */
export interface TournamentPaymentAuthority {
  matchPayment(
    operation: TournamentPaymentOperation,
    plan: TournamentPaymentPlan,
    includeService?: boolean,
  ): Promise<unknown>;
}
export interface TournamentPaymentState {
  status?: unknown;
  receipt?: unknown;
  refund?: unknown;
}
export interface TournamentPaymentError {
  status?: unknown;
}
export interface TournamentChargeReceipt {
  key?: unknown;
  currency?: unknown;
  paidGold?: unknown;
  paidService?: unknown;
  ticketCreditAmount?: unknown;
  creditTicketCount?: unknown;
  grossGold?: unknown;
  grossService?: unknown;
  ticketRate?: unknown;
  paidTicketCount?: unknown;
  ticketId?: unknown;
}
