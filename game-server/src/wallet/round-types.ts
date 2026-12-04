import type {
  FinanceGameRoute,
  FinanceRouteIndex,
  FinanceRoomConfig,
} from "../../../shared/rpc/game-routes.ts";
import type { FinanceOperation, FinancePhase } from "../../../shared/types.ts";
import type { WalletSession } from "./types.ts";

export interface FinanceTable {
  agentId?: number;
  cfg?: FinanceRoomConfig;
}
export interface FinanceAccount {
  userId: number;
  currencyType: string;
}
export interface FinanceCarry {
  token: string;
  tableKey: string;
  revision: number;
}
export interface FinanceBet {
  amount: number;
  areaId?: string | number;
}
export interface FinanceSettlementInput {
  session: WalletSession;
  payout: number;
  pump?: number;
  record?: unknown;
  netScore?: number;
  carry?: FinanceCarry;
}
export interface FinanceNetInput {
  session: WalletSession;
  score: number;
  pump?: number;
  record?: unknown;
  carry: FinanceCarry;
}
export interface FinanceItem extends FinanceAccount {
  betAmount: string;
  payout: string;
  profit: string;
  pump: string;
  record: string;
  netScore?: string;
  carry?: FinanceCarry;
}
export interface FinanceBetResult {
  ok: boolean;
  balance?: number;
  betDigest?: string;
}
export interface FinanceCancelResult {
  ok: boolean;
  refund: number;
  balance?: number;
}
export interface FinanceSettlementResult {
  ok: boolean;
  balances: Map<number, number>;
}
export type FinanceMethod =
  "bet" | "prePay" | "settlement" | "cancelBet" | "renewReservation" | "getRoundFinanceState";
export interface FinanceRequest {
  roundId: string;
  agent?: number;
  gameId?: number;
  level?: number;
  requestId?: string;
  settlementId?: string;
  betId?: string;
  reservationId?: string;
  betDigest?: string;
  expectedBetDigest?: string;
  outcomeHash?: string;
  timeoutSeconds?: number;
  extendSeconds?: number;
  mode?: string;
  userId?: number;
  currencyType?: string;
  items?: readonly (FinanceAccount & {
    amount?: string;
    areaId?: string;
    betId?: string;
    payout?: string;
    carry?: FinanceCarry;
    netScore?: string;
    betAmount?: string;
    profit?: string;
    pump?: string;
    record?: string;
  })[];
}
/** RPC schema contract. Existing runtime checks still validate economic fields. */
export interface FinanceResponseItem {
  code: number;
  userId: number;
  currency: string;
  betId?: string;
  accepted?: boolean;
}
export interface FinanceResponse {
  code: number;
  roundId: string;
  state: FinancePhase;
  reason?: string;
  success?: boolean;
  items?: FinanceResponseItem[];
  betDigest?: string;
  settlementId?: string;
  reservationId?: string;
  expiresAt?: string | number;
  outcomeHash?: string;
  refundAmount?: string;
  currency?: string;
  betRevision?: string | number;
}
export interface FinanceRpc {
  finance(method: FinanceMethod, request: FinanceRequest, agent: number): Promise<FinanceResponse>;
}
export interface RoundCommand {
  signature: string;
  task?: Promise<unknown>;
}
export interface RoundSettlement {
  id: string;
  signature: string;
  task?: Promise<FinanceSettlementResult>;
}
export interface RoundState {
  route: Readonly<FinanceGameRoute>;
  roundId: string;
  agent: number;
  level: number;
  revision: number;
  digest: string;
  sequence: number;
  phase: FinancePhase;
  accounts: Map<string, FinanceAccount & { amount: number }>;
  commands: WeakMap<object, RoundCommand>;
  tail: Promise<unknown>;
  reservation: { id: string; expiresAt: number; outcomeHash: string; signature: string } | null;
  settlement: RoundSettlement | null;
  lastOperation?: FinanceOperation;
  blocked?: boolean;
}
export interface RoundFinanceOptions {
  routes?: FinanceRouteIndex | null;
  clock?: () => number;
}
