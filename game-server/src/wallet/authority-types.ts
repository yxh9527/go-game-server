import type { AsyncLocalStorage } from "node:async_hooks";
import type { WalletSession, WalletLog, WalletMetadata, CarryOwnership } from "./types.ts";
import type {
  FinanceCarry,
  FinanceTable,
  FinanceSettlementInput,
  FinanceNetInput,
} from "./round-types.ts";
import type { createRoundFinance } from "./round-finance.ts";

export interface CashIdentity {
  agentId: number;
  userId: number;
  currency: string;
}
export interface CashCarry extends CarryOwnership {
  revision: number;
}
export interface CashObservation {
  balance: number;
  revision: number;
  carry: CashCarry | null;
  ttlMs: number;
}
export interface CachedCashAccount extends CashIdentity {
  balance: number;
  revision: number;
  carry: CashCarry | null;
  expiresAt: number;
  observedRead: number;
}
export type CashStepKind = "reserve" | "release" | "renew" | "carryDelta" | "debit" | "credit";
export interface CashStep {
  id: string;
  account: number;
  kind: CashStepKind;
  amount: number;
  token?: string;
  tableKey?: string;
  revision?: number;
  keepOwner?: boolean;
}
export interface CashRequest {
  id: string;
  accounts: (CashIdentity & { revision: number })[];
  steps: CashStep[];
}
export interface CashResponse {
  accounts: (CashIdentity & CashObservation)[];
}
export interface CashCommon {
  cashRead(account: CashIdentity): Promise<CashObservation>;
  cashApply(request: CashRequest): Promise<CashResponse>;
}
export interface CashRpc {
  common: CashCommon;
}
export interface AuthorityMember {
  uid?: number;
  point?: number;
  bot?: boolean;
  carryMode?: string;
  member?: AuthorityMember;
}
export interface SeatBook {
  member: AuthorityMember;
  session: WalletSession;
  bet: number;
  payout: number;
  point: number;
  opening: number;
  registered?: boolean;
  netActive?: boolean;
  creditCarry?: FinanceCarry;
}
export interface AuthorityRound {
  lotterySeatBooks?: Map<number, SeatBook>;
  bankerAccounts?: Map<number, { cap: number }>;
  participants?: AuthorityMember[];
  statsPlayers?: AuthorityMember[];
}
export interface RetainedBankers {
  entries?: { uid?: number; session: WalletSession; onBanker?: boolean; dirty?: boolean }[];
  refunds?: { session?: WalletSession; e?: { session?: WalletSession } }[];
}
export interface SeatFinanceResult {
  uid?: number;
  score?: number;
  xiaZhuData?: number;
  tax?: number;
  take?: number;
}
export interface AuthorityTable extends FinanceTable {
  gameId?: string;
  roomId?: number;
  roomType?: number;
  kind?: string;
  playMode?: number;
  currentInning?: number;
  inning?: number;
  phase?: string;
  hand?: AuthorityRound | null;
  members?: AuthorityMember[];
  playerSessions?: Map<number, WalletSession>;
  playerBets?: Map<number, readonly unknown[]>;
  hundredBankers?: RetainedBankers;
  casinoBankers?: RetainedBankers;
  hundredSettledInning?: number;
  casinoWalletDirty?: { size: number };
  casinoWalletTask?: unknown;
  lotteryRound?: object;
  beginSeatFinance?(hand: AuthorityRound, players: readonly AuthorityMember[]): void;
  finishSeatFinance?(
    hand: AuthorityRound,
    results: readonly SeatFinanceResult[],
    publicResult?: unknown,
  ): void;
}
export interface CashBinding {
  session: WalletSession;
  table: AuthorityTable;
  tableKey: string;
  token: string;
  released?: boolean;
  pendingDeparture?: boolean;
  netHand?: AuthorityRound;
}
export interface CashReport {
  agentId?: unknown;
  replayOnly?: unknown;
  userId?: unknown;
  [field: string]: unknown;
}
export type FinanceAction = () => unknown | PromiseLike<unknown>;
export type CashOrder =
  { step: CashStep; action?: never } | { action: FinanceAction; step?: never };
export interface CashTransaction {
  accounts: Map<string, CachedCashAccount>;
  keys: Map<string, number>;
  steps: CashStep[];
  ordered: CashOrder[];
  financeActions: FinanceAction[];
  financeCredits: boolean;
  financeSettlement: boolean;
  deliveries: (() => unknown)[];
  closed: boolean;
  log?: WalletLog;
  request?: CashRequest;
  unsupportedFinance?: boolean;
  finalReports?: Map<AuthorityTable, Map<number, CashReport>>;
}
export type FinanceController = ReturnType<typeof createRoundFinance>;
export interface AuthorityState<M extends AuthorityMember = AuthorityMember> {
  context: AsyncLocalStorage<CashTransaction>;
  accounts: Map<string, CachedCashAccount>;
  members: Set<M>;
  tail: Promise<unknown>;
  unconfirmedAccounts: Set<string>;
  readSerial: number;
  finance?: FinanceController | null;
  financeTypes?: Set<number>;
  bankerNetEnabled?: boolean;
}
export interface AuthorityRuntime {
  registry?: {
    sessions: ReadonlyMap<unknown, WalletSession>;
    tables: ReadonlyMap<unknown, AuthorityTable>;
    roomManager?: unknown;
  };
  wallet?: unknown;
  config?: { finance?: { banker_net?: boolean } };
  log?: WalletLog;
}
export interface StageOptions {
  financeTable?: AuthorityTable;
  meta?: WalletMetadata;
  fields?: { token: string; tableKey: string; revision?: number; keepOwner?: boolean };
}
export interface AuthorityMetadata extends WalletMetadata {
  table?: AuthorityTable;
  finance?: {
    kind: string;
    table: AuthorityTable;
    round: AuthorityRound;
    bets?: { areaId?: string | number; amount: number }[];
  };
}
export interface BankerTransfer {
  session: WalletSession;
  member?: AuthorityMember;
  score: number;
  cap: number;
}
export interface BankerFinanceResult extends FinanceSettlementInput {
  netScore: number;
  carry: FinanceCarry;
  record: unknown;
}
