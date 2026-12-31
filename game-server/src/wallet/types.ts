import type {
  FinanceGameRoute,
  FinanceRouteIndex,
  FinanceRoomConfig,
} from "../../../shared/rpc/game-routes";
import type { FinanceOperation, FinancePhase } from "../../../shared/types";
import type { AsyncLocalStorage } from "node:async_hooks";
import type { createRoundFinance } from "./round-finance";

/** Minimum account fields used by wallet primitives, without a legacy any index. */
export interface WalletSession {
  userId?: number;
  agentId?: number;
  currency?: string;
  wallet?: number;
  name?: unknown;
  bot?: boolean;
  carryAmount?: number;
  availableBalance?: number;
  authenticated?: boolean;
  superseded?: boolean;
}
export interface WalletResult {
  ok: boolean;
  balance?: number;
  carry?: number;
}
export interface WalletBalanceResult extends WalletResult {
  balance: number;
}
export interface WalletMetadata {
  key?: string | number;
  operation?: object | null;
  carryToken?: string;
  [field: string]: unknown;
}
export interface WalletAccount {
  balance: number;
  revision?: number;
}
export interface WalletLog {
  info?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}
export interface WalletOptions {
  log?: WalletLog;
  [field: string]: unknown;
}
export interface CarryMember {
  uid?: number;
  point?: number;
  carryMode?: string;
}
export interface CarryTable {
  agentId?: number;
  gameId?: string;
  roomId?: number;
  roomType?: number;
  mtt?: unknown;
  phase?: string;
  carryFault?: string;
  members?: CarryMember[];
  hand?: {
    participants?: CarryMember[];
    statsPlayers?: (CarryMember & { member?: CarryMember })[];
  } | null;
}
export interface CarryRecord {
  tableKey: string;
  token: string;
  amount: number;
  expiresAt: number;
  ttlMs?: number;
}
export interface CarryEntry extends CarryRecord {
  session: WalletSession;
  table: CarryTable;
  released?: boolean;
  expired?: boolean;
  pendingDeparture?: boolean;
}
export interface CarryStore {
  get(session: WalletSession): CarryRecord | null | Promise<CarryRecord | null>;
}
export interface CarrySource {
  mode?: string;
  carryEnabled?: boolean;
  load?(session: WalletSession): unknown | PromiseLike<unknown>;
  debit?(
    session: WalletSession,
    amount: number,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void>;
  credit?(
    session: WalletSession,
    amount: number,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void>;
}
export interface CarryMethods {
  carryEnabled: boolean;
  setCarryStore(store: CarryStore): void;
  refreshCarry(session: WalletSession): Promise<CarryRecord | null>;
  checkCashEntry(session: WalletSession, table: CarryTable): Promise<CarryEntry | null>;
  load(session: WalletSession): Promise<WalletSession>;
  available(session: WalletSession): number;
  carryRecord(session: WalletSession): CarryRecord | null;
  assertCashEntry(session: WalletSession, table: CarryTable): CarryEntry | null;
  reserveCarry(
    session: WalletSession,
    member: CarryMember,
    table: CarryTable,
    amount: unknown,
  ): WalletResult;
  transferCarry?(
    session: WalletSession, from: CarryTable, member: CarryMember,
    to: CarryTable, next: CarryMember,
  ): void;
  releaseCarry(
    session: WalletSession,
    member: CarryMember | undefined,
    amount?: unknown,
    keepOwner?: boolean,
  ): boolean;
  renewCarry(member: CarryMember): void;
  guardCashTable(table: CarryTable): void;
  releaseFinishedCarries(table: CarryTable): void;
  debit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void>;
}
export interface CoreWallet {
  readonly mode: string;
  load(session: WalletSession): Promise<WalletSession>;
  debit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void>;
  credit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void>;
  persist(session: WalletSession): Promise<void>;
}
/** The implementation can be local or authoritative; both expose this facade.
 * Provider-specific transactions are typed in their own migration boundary. */
export interface CarryOwnership {
  tableKey: string;
  token: string;
  amount: number;
  revision?: number;
}
export interface RpcWallet
  extends
    CoreWallet,
    Omit<CarryMethods, "debit" | "setCarryStore" | "assertCashEntry" | "checkCashEntry"> {
  authoritative?: boolean;
  setCarryStore?(store: CarryStore): void;
  assertCashEntry(session: WalletSession, table: CarryTable): CarryOwnership | null;
  checkCashEntry(session: WalletSession, table: CarryTable): Promise<CarryOwnership | null>;
}
export interface WalletRpc {
  common: object;
}
export interface DevelopmentWalletCommon {
  getBalance(userId: number): unknown | PromiseLike<unknown>;
  debit?(userId: number | undefined, amount: unknown, meta?: WalletMetadata): WalletBalanceResult;
  credit?(userId: number | undefined, amount: unknown, meta?: WalletMetadata): WalletBalanceResult;
}
export type WalletOutcome = WalletResult | void | PromiseLike<WalletResult | void>;
export interface ResolvedWalletBase extends Omit<
  CarryMethods,
  "setCarryStore" | "assertCashEntry" | "checkCashEntry"
> {
  readonly mode?: string;
  credit?: CoreWallet["credit"];
  persist?(session: WalletSession): void | PromiseLike<void>;
  canDebit?(session: WalletSession, amount: unknown): boolean;
  setCarryStore?(store: CarryStore): void;
  assertCashEntry(session: WalletSession, table: CarryTable): CarryOwnership | null;
  checkCashEntry(session: WalletSession, table: CarryTable): Promise<CarryOwnership | null>;
}
export type AuthorityCapabilities = Pick<
  ReturnType<typeof import("./authoritative").createAuthoritativeWallet>,
  | "authoritative"
  | "lottery"
  | "bankerNetEnabled"
  | "bankerNetEnabledFor"
  | "lotteryFor"
  | "configureLottery"
  | "settleLottery"
  | "stageFinalReports"
  | "registerBanker"
  | "bankerResult"
  | "reserveLottery"
  | "awaitReserveLottery"
  | "renewLottery"
  | "guardExternalMoney"
  | "managed"
  | "settlementPending"
  | "prepareEntry"
  | "run"
  | "deliver"
>;
export type ResolvedWallet = ResolvedWalletBase & Partial<AuthorityCapabilities>;
export type CreatedWallet = CoreWallet &
  Partial<Omit<ResolvedWallet, "mode" | "load" | "debit" | "credit" | "persist">>;
export interface WalletCreationConfig {
  mode?: unknown;
  local_balance?: unknown;
  wallet?: { mode?: unknown; local_balance?: unknown };
}
export interface WalletDependencies {
  rpc?: WalletRpc;
  log?: WalletLog;
  [field: string]: unknown;
}
export interface DevelopmentWalletModule {
  LocalWallet: new (
    options: WalletOptions & { localBalance?: number },
  ) => CoreWallet & { canDebit(session: WalletSession, amount: unknown): boolean };
  sessionOnlyWallet<T>(create: () => T): T;
}
/** Internal hosts can be service contexts, table IO or a directly supplied adapter. */
export interface WalletHostFields {
  wallet?: unknown;
  runtime?: unknown;
  io?: unknown;
  table?: unknown;
  lotteryTable?: unknown;
}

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
  | "bet"
  | "prePay"
  | "settlement"
  | "cancelBet"
  | "renewReservation"
  | "getRoundFinanceState"
  | "getPoolControlDecision";
export interface FinanceRequest {
  roundId: string;
  agent?: number;
  gameId?: number;
  level?: number;
  requestId?: string;
  settlementId?: string;
  betId?: string;
  reservationId?: string;
  reservationMode?: string;
  /** Legacy B field; A never sends it (REPLACE disabled). */
  replaceReservationId?: string;
  betDigest?: string;
  expectedBetDigest?: string;
  outcomeHash?: string;
  timeoutSeconds?: number;
  extendSeconds?: number;
  mode?: string;
  userId?: number;
  currencyType?: string;
  preferredMode?: string;
  candidates?: readonly {
    id: string;
    mode: string;
    betAmount: string;
    payout: string;
  }[];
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
export interface PoolControlDecisionRequest {
  requestId: string;
  roundId?: string;
  gameId: number;
  agent: number;
  level: number;
  currencyType?: string;
  userId?: number;
  preferredMode?: string;
  candidates: {
    id: string;
    mode: string;
    betAmount: string;
    payout: string;
  }[];
}
export interface PoolControlDecisionResponse {
  code?: unknown;
  mode?: unknown;
  selectedCandidateId?: unknown;
  maxPayout?: unknown;
  decisionId?: unknown;
  reason?: unknown;
  selectedNetPayoutCny?: unknown;
  poolAvailableCny?: unknown;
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
  reservationMode?: string;
  expiresAt?: string | number;
  outcomeHash?: string;
  refundAmount?: string;
  currency?: string;
  betRevision?: string | number;
  mode?: unknown;
  selectedCandidateId?: unknown;
  maxPayout?: unknown;
  decisionId?: unknown;
  selectedNetPayoutCny?: unknown;
  poolAvailableCny?: unknown;
}
export interface FinanceRpc {
  finance(method: FinanceMethod, request: FinanceRequest, agent: number): Promise<FinanceResponse>;
  finance(
    method: "getPoolControlDecision",
    request: PoolControlDecisionRequest,
    agent?: number,
  ): Promise<PoolControlDecisionResponse | null | undefined>;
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
  reservation: {
    id: string;
    expiresAt: number;
    outcomeHash: string;
    signature: string;
    mode?: string;
  } | null;
  settlement: RoundSettlement | null;
  lastOperation?: FinanceOperation;
}
export interface RoundFinanceOptions {
  routes?: FinanceRouteIndex | null;
  clock?: () => number;
}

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
  folded?: boolean;
  casinoWalletSession?: WalletSession;
  uid?: number;
  point?: number;
  openingPoint?: number;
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
  foldedCarry?: FinanceCarry;
}
export interface AuthorityRound {
  sideWagers?: ReadonlyMap<number, { session: WalletSession }>;
  lotterySeatBooks?: Map<number, SeatBook>;
  bankerAccounts?: Map<number, { cap: number }>;
  participants?: AuthorityMember[];
  statsPlayers?: AuthorityMember[];
  seatLiabilityReservationId?: string;
  /** Locked PrePay economic outcome; settle must reuse the same hash input. */
  seatReserveOutcome?: unknown;
  /**
   * Open-reveal PrePay refused this economic outcome (no successful reserve).
   * Settlement must not PrePay the same outcome again.
   */
  seatRejectedPrepayOutcome?: unknown;
}
export interface RetainedBankers {
  entries?: {
    uid?: number;
    session: WalletSession;
    onBanker?: boolean;
    dirty?: boolean;
    collateralMember?: AuthorityMember;
  }[];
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
export interface CashOperationContext {
  operation: string;
  table: AuthorityTable;
  round?: AuthorityRound;
}
export type CashOrder =
  | { step: CashStep; action?: never; wager?: never }
  | {
      action: FinanceAction;
      step?: never;
      wager?: { table: AuthorityTable; round: AuthorityRound };
      context?: CashOperationContext;
    };
export interface CashTransaction {
  entryOnly?: boolean;
  accounts: Map<string, CachedCashAccount>;
  loadedAccounts: Set<string>;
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
  readSerial: number;
  finance?: FinanceController | null;
  financeTypes?: Set<number>;
  bankerNetEnabled?: boolean;
  bankerNetTypes?: Set<number>;
}
export interface AuthorityRuntime {
  registry?: {
    sessions: ReadonlyMap<unknown, WalletSession>;
    tables: ReadonlyMap<unknown, AuthorityTable>;
    roomManager?: unknown;
  };
  wallet?: unknown;
  config?: {
    finance?: { banker_net?: boolean; banker_net_room_types?: readonly number[] };
  };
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
