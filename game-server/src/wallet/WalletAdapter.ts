import type {
  WalletSession,
  WalletOptions,
  WalletLog,
  WalletResult,
  WalletBalanceResult,
  WalletMetadata,
} from "./types.ts";
export class WalletAdapter {
  declare log: WalletLog;
  declare available?: (session: WalletSession) => number;

  constructor(options: WalletOptions = {}) {
    this.log = options.log || console;
  }

  get mode() {
    return "base";
  }

  balance(session: WalletSession): number {
    return Number(session?.wallet) || 0;
  }

  canDebit(session: WalletSession, amount: unknown): boolean {
    const available = this.available ? this.available(session) : this.balance(session);
    return (
      typeof amount === "number" &&
      Number.isSafeInteger(amount) &&
      amount >= 0 &&
      Number.isSafeInteger(available) &&
      available >= amount
    );
  }

  async load(_session: WalletSession): Promise<WalletSession> {
    throw new Error("load not implemented");
  }

  debit(
    _session: WalletSession,
    _amount: unknown,
    _meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void> {
    throw new Error("debit not implemented");
  }

  credit(
    _session: WalletSession,
    _amount: unknown,
    _meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void> {
    throw new Error("credit not implemented");
  }

  async persist(_session: WalletSession): Promise<void> {}
}

export function applyDebit(session: WalletSession, amount: unknown): WalletBalanceResult {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0)
    throw new Error("Invalid wallet amount");
  const n = amount;
  if (n <= 0) {
    return { ok: true, balance: Number(session.wallet) || 0 };
  }
  const cur = Number(session.wallet) || 0;
  if (!Number.isSafeInteger(cur) || cur < n) {
    return { ok: false, balance: cur };
  }
  session.wallet = cur - n;
  return { ok: true, balance: session.wallet };
}

export function applyCredit(session: WalletSession, amount: unknown): WalletBalanceResult {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0)
    throw new Error("Invalid wallet amount");
  const n = amount;
  if (!Number.isSafeInteger((Number(session.wallet) || 0) + n))
    throw new Error("Invalid wallet balance");
  session.wallet = (Number(session.wallet) || 0) + n;
  return { ok: true, balance: session.wallet };
}
