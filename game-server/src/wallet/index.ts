import type {
  WalletSession,
  WalletMetadata,
  WalletOutcome,
  WalletOptions,
  CarrySource,
  ResolvedWallet,
  CreatedWallet,
  WalletCreationConfig,
  WalletDependencies,
  DevelopmentWalletModule,
  WalletHostFields,
} from "./types.ts";
import { applyCredit, applyDebit } from "./WalletAdapter.ts";
import { createRequire } from "node:module";
import { env } from "../../../shared/rpc/env.ts";
import { OnlineWallet } from "./OnlineWallet.ts";
import { createRpcWallet } from "./rpcWallet.ts";
import { enableCarry } from "./carry.ts";
export { hasCarry, cashTableKey, CARRY_TTL_MS, CARRY_RENEW_MS } from "./carry.ts";

export { OnlineWallet, createRpcWallet };

const require = createRequire(import.meta.url);
const tableWallet = Symbol.for("gogame.test.table.wallet");
function localWallet(options: WalletOptions & { localBalance?: number }, sessionOnly = false) {
  if (!env.isDev)
    throw new Error("Local wallet is only available in dev; configure a production wallet");
  const {
    LocalWallet,
    sessionOnlyWallet,
  }: DevelopmentWalletModule = require("../../../cache/wallet/LocalWallet.ts");
  const create = () => enableCarry(new LocalWallet(options));
  return sessionOnly ? sessionOnlyWallet(create) : create();
}

export function createWallet(
  config: WalletCreationConfig = {},
  deps: WalletDependencies = {},
): CreatedWallet {
  if (deps.rpc) {
    return createRpcWallet(deps.rpc);
  }
  const mode = String(config.mode || config.wallet?.mode || "local").toLowerCase();
  if (mode === "online" || mode === "prod" || mode === "production") {
    return new OnlineWallet({
      log: deps.log,
    });
  }
  return localWallet({
    localBalance: Number(config.local_balance ?? config.wallet?.local_balance ?? 1000000),
    log: deps.log,
  });
}

function hostFields(host: unknown): WalletHostFields {
  return host !== null && (typeof host === "object" || typeof host === "function") ? host : {};
}
export function walletOf(host: unknown): ResolvedWallet {
  const source = hostFields(host),
    runtime = hostFields(source.runtime),
    io = hostFields(source.io);
  const wallet = source.wallet || runtime.wallet || io.wallet;
  // Hosts are internal adapter injection points. Optional provider methods
  // stay optional; enableCarry installs only its existing carry operations.
  if (wallet) return enableCarry(wallet as CarrySource & Partial<ResolvedWallet>);
  if (!env.isDev) throw new Error("A production wallet is required");
  if (source.table) {
    const table = source.table as object & { [tableWallet]?: ResolvedWallet };
    return (table[tableWallet] ||= localWallet({ localBalance: 0 }));
  }
  return localWallet({ localBalance: 0 }, true);
}

export function debit(
  session: WalletSession,
  amount: unknown,
  host?: unknown,
  meta?: WalletMetadata,
): WalletOutcome {
  const source = hostFields(host);
  return walletOf(host).debit(session, amount, {
    ...meta,
    table: source.table || hostFields(source.io).table || source.lotteryTable,
  });
}

export function credit(
  session: WalletSession,
  amount: unknown,
  host: unknown,
  meta?: WalletMetadata,
): WalletOutcome {
  const source = hostFields(host);
  return walletOf(host).credit!(session, amount, {
    ...meta,
    table: source.table || hostFields(source.io).table || source.lotteryTable,
  });
}

export function canDebit(session: WalletSession, amount: unknown, host: unknown): boolean {
  return walletOf(host).canDebit!(session, amount);
}

/** Synchronous game flows accept the same truthy ok field as before; a pending
 * asynchronous result is not a confirmed game action. */
export function walletSucceeded(result: unknown): boolean {
  return (
    result !== null &&
    (typeof result === "object" || typeof result === "function") &&
    "ok" in result &&
    Boolean(result.ok)
  );
}
export function walletRejected(result: unknown): boolean {
  return (
    result !== null &&
    (typeof result === "object" || typeof result === "function") &&
    "ok" in result &&
    result.ok === false
  );
}
export function walletBalance(result: unknown): number | undefined {
  return result !== null &&
    (typeof result === "object" || typeof result === "function") &&
    "balance" in result &&
    typeof result.balance === "number"
    ? result.balance
    : undefined;
}

export { applyCredit, applyDebit };
