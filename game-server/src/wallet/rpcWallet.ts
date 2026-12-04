import type {
  WalletSession,
  WalletAccount,
  WalletMetadata,
  WalletBalanceResult,
  WalletRpc,
  DevelopmentWalletCommon,
  AuthoritativeWalletFactory,
  RpcWallet,
} from "./types.ts";
import { env } from "../../../shared/rpc/env.ts";
import { bindBalance, unavailable, walletOperation } from "./operations.ts";
import { enableCarry } from "./carry.ts";
import { rel } from "../rel.ts";
import type { CashRpc } from "./authority-types.ts";
const version = new URL(import.meta.url).searchParams.get("v") || "0";
// Keep the original versioned factory dependency and its checked export type.
const { createAuthoritativeWallet } = await rel<AuthoritativeWalletFactory>(
  import.meta.url,
  "./authoritative.ts",
  version,
);

const accountsKey = Symbol.for("gogame.wallet.accounts");

/**
 * 游戏侧钱包门面。余额权威在 rpc.common，业务不要直接 new Dev/Prod。
 */
export function createRpcWallet(rpc: WalletRpc): RpcWallet {
  // The shared RPC adapter selects cashRead/cashApply in production. Runtime
  // selection cannot narrow the opaque common object used by dev fixtures.
  if (!env.isDev) return createAuthoritativeWallet(rpc as CashRpc);
  const common = rpc.common as DevelopmentWalletCommon & {
    [accountsKey]?: Map<string, WalletAccount>;
  };
  const accounts = (common[accountsKey] ||= new Map<string, WalletAccount>());
  function attach(session: WalletSession, balance?: number): WalletAccount {
    const key = JSON.stringify([
      Number(session.agentId) || 0,
      Number(session.userId),
      session.currency || "CNY",
    ]);
    if (!accounts.has(key))
      accounts.set(key, { balance: balance ?? (Number(session.wallet) || 0) });
    const account = accounts.get(key)!;
    bindBalance(session, account);
    return account;
  }
  const wallet = enableCarry(
    {
      mode: env.isDev ? "local" : "online",
      async load(session: WalletSession): Promise<WalletSession> {
        if (!session?.userId) {
          session.wallet = Number(session.wallet) || 0;
          return session;
        }
        const account = attach(session);
        const revision = account.revision || 0;
        const balance = Number(await common.getBalance(session.userId));
        if (!Number.isSafeInteger(balance) || balance < 0)
          throw new Error("Invalid wallet balance");
        if (revision === (account.revision || 0)) account.balance = balance;
        return session;
      },
      debit(
        session: WalletSession,
        amount: unknown,
        meta?: WalletMetadata,
      ): WalletBalanceResult | Promise<WalletBalanceResult> {
        if (!env.isDev) throw unavailable();
        const account = attach(session);
        return walletOperation(rpc.common, session, amount, "debit", meta, () => {
          const paid = common.debit!(session.userId, amount, meta);
          if (paid.ok) {
            account.balance = paid.balance;
            account.revision = (account.revision || 0) + 1;
          }
          return paid;
        });
      },
      credit(
        session: WalletSession,
        amount: unknown,
        meta?: WalletMetadata,
      ): WalletBalanceResult | Promise<WalletBalanceResult> {
        if (!env.isDev) throw unavailable();
        const account = attach(session);
        return walletOperation(rpc.common, session, amount, "credit", meta, () => {
          const paid = common.credit!(session.userId, amount, meta);
          if (paid.ok) {
            account.balance = paid.balance;
            account.revision = (account.revision || 0) + 1;
          }
          return paid;
        });
      },
      async persist(_session: WalletSession): Promise<void> {
        // A balance snapshot is never a money operation.
      },
    },
    rpc.common,
  );
  return wallet;
}
