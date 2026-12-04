import type { BlackjackSession, CasinoCollateral } from "./types.ts";

/** The reviewed interface used by casino callers. The shared wallet
 * implementation remains a separate, progressively typed migration boundary. */
export interface CasinoFinanceResult {
  session: BlackjackSession;
  payout: number;
  record: unknown;
  netScore?: number;
  carry?: { token: string; tableKey: string; revision: number };
}
export interface CasinoBankerAccount {
  session: BlackjackSession;
  member?: CasinoCollateral;
  cap: number;
  score: number;
}
/** Use the checked implementation exports, including asynchronous outcomes. */
export type CasinoWalletFacade = Pick<
  typeof import("../../wallet/index.ts"),
  "walletOf" | "debit" | "credit" | "walletSucceeded" | "walletBalance"
>;
