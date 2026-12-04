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
export type AuthoritativeWalletFactory = Pick<
  typeof import("./authoritative.ts"),
  "createAuthoritativeWallet"
>;
export interface RpcServiceModule {
  readonly rpcService: WalletRpc | null;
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
  ReturnType<typeof import("./authoritative.ts").createAuthoritativeWallet>,
  | "authoritative"
  | "lottery"
  | "bankerNetEnabled"
  | "lotteryFor"
  | "configureLottery"
  | "settleLottery"
  | "stageFinalReports"
  | "registerBanker"
  | "bankerResult"
  | "reserveLottery"
  | "renewLottery"
  | "guardExternalMoney"
  | "managed"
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
