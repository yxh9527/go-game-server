import {
  applyCredit,
  applyDebit,
  WalletAdapter,
} from "../../game-server/src/wallet/WalletAdapter.ts";
import { bindBalance, walletOperation } from "../../game-server/src/wallet/operations.ts";
import type {
  WalletSession,
  WalletAccount,
  WalletOptions,
  WalletMetadata,
  WalletBalanceResult,
} from "../../game-server/src/wallet/types.ts";

const sessionWalletKey = Symbol.for("gogame.dev.wallet.session-only.v1");
// The fallback is only used after the production guard in wallet/index.js.
// Keep its original store across code replacement; never retain the factory.
export function sessionOnlyWallet<T>(create: () => T): T {
  const resident = globalThis as typeof globalThis & { [sessionWalletKey]?: unknown };
  return (resident[sessionWalletKey] ||= create()) as T;
}

export class LocalWallet extends WalletAdapter {
  declare localBalance: number;
  declare store: Map<string, WalletAccount>;

  constructor(options: WalletOptions & { localBalance?: number } = {}) {
    super(options);
    this.localBalance = Number(options.localBalance ?? 1000000);
    this.store = new Map();
  }

  get mode() {
    return "local";
  }

  async load(session: WalletSession): Promise<WalletSession> {
    if (!session) {
      return session;
    }
    const key = this.#key(session);
    if (!key) {
      session.wallet ??= this.localBalance;
      return session;
    }
    if (!this.store.has(key))
      this.store.set(key, { balance: session.wallet! > 0 ? session.wallet! : this.localBalance });
    bindBalance(session, this.store.get(key)!);
    session.name ||= `local-${session.userId}`;
    return session;
  }

  debit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletBalanceResult | Promise<WalletBalanceResult> {
    this.#attach(session);
    return walletOperation(this, session, amount, "debit", meta, () => applyDebit(session, amount));
  }

  credit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletBalanceResult | Promise<WalletBalanceResult> {
    this.#attach(session);
    return walletOperation(this, session, amount, "credit", meta, () =>
      applyCredit(session, amount),
    );
  }

  async persist(session: WalletSession): Promise<void> {
    // Persistence cannot write an old socket's snapshot over the account.
    this.#attach(session);
  }

  #key(session: WalletSession): string | null {
    return session?.userId
      ? `${Number(session.agentId) || 0}:${Number(session.userId)}:${session.currency || "CNY"}`
      : null;
  }

  #attach(session: WalletSession): void {
    const key = this.#key(session);
    const account = key === null ? undefined : this.store.get(key);
    if (account) bindBalance(session, account);
  }
}
