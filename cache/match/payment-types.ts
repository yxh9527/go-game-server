import type { WalletSession } from "../../game-server/src/wallet/types.ts";

export type DevelopmentPaymentOperation = "charge" | "refund" | "award";
export interface DevelopmentPaymentPlan extends Record<string, unknown> {
  key: string;
  agentId: number;
  matchId: number;
  userId: number;
  currency: string;
  gold?: number;
  service?: number;
  total?: number;
  ticketCount?: number;
  ticketCredit?: boolean;
  kind?: string;
  amount?: number;
}
export interface DevelopmentRefund {
  key: string;
  currency: string;
  refunded: number;
  uncharged?: boolean;
}
export interface DevelopmentPaymentResult {
  key: string;
  currency: string;
  paidGold?: number;
  paidService?: number;
  amount?: number;
  refunded?: number | false | DevelopmentRefund;
  uncharged?: boolean;
}
export interface DevelopmentPaymentLedgerEntry extends Omit<DevelopmentPaymentResult, "refunded"> {
  refunded?: false | DevelopmentRefund;
}
export type DevelopmentPaymentAuthority = Record<
  DevelopmentPaymentOperation,
  (plan: DevelopmentPaymentPlan, includeService?: boolean) => Promise<DevelopmentPaymentResult>
>;
export interface DevelopmentMoneyResult {
  ok?: unknown;
}
export interface DevelopmentMatchPaymentRuntime {
  config?: { game_server?: string; match_control_secret?: string };
  tournamentPayments?: Map<string, DevelopmentPaymentLedgerEntry>;
  rpc: {
    common: {
      debit(userId: number, amount: number): unknown;
      credit(userId: number, amount: number): unknown;
    };
  };
}
export interface RawDevelopmentPaymentPlan {
  key?: unknown;
  agentId?: unknown;
  matchId?: unknown;
  userId?: unknown;
  currency?: unknown;
  ticketCount?: unknown;
  ticketCredit?: unknown;
  gold?: unknown;
  service?: unknown;
  total?: unknown;
  kind?: unknown;
  amount?: unknown;
}
export interface DevelopmentWalletRequest {
  agentId?: unknown;
  matchId?: unknown;
  operation?: unknown;
  plan?: RawDevelopmentPaymentPlan | null;
}
export interface DevelopmentWalletEntry {
  plan: RawDevelopmentPaymentPlan;
  receipt: DevelopmentPaymentResult;
  refund?: DevelopmentRefund;
}
export interface DevelopmentWalletState {
  ledger: Map<string, DevelopmentWalletEntry>;
  queues: Map<unknown, Promise<DevelopmentPaymentResult>>;
}
export interface DevelopmentWalletTable {
  roomId?: number;
  agentId?: number;
  gameId?: string;
}
export interface DevelopmentWalletIO {
  send(socket: unknown, messageId: number, balance: number): unknown;
}
export interface DevelopmentWalletRuntime {
  localMatchWallet?: DevelopmentWalletState;
  gateway: { getLoginData(userId: number): Promise<{ agentId?: unknown }> };
  wallet: {
    load(session: WalletSession): Promise<unknown>;
    persist(session: WalletSession): Promise<unknown>;
    debit(session: WalletSession, amount: number): unknown;
    credit(session: WalletSession, amount: number): unknown;
  };
  registry: { sessions: ReadonlyMap<unknown, WalletSession & DevelopmentWalletTable> };
}
