import type { WalletSession, WalletMetadata, WalletAccount } from "./types.ts";
// Keep receipts on the resident wallet/RPC object, including across hot imports.
const stateKey = Symbol.for("gogame.wallet.operations");
interface Receipt {
  amount: number;
  value?: unknown;
}
interface ReceiptState {
  keys: Map<string, Receipt>;
  objects: WeakMap<object, Map<string, Receipt>>;
}
type ReceiptOwner = object & { [stateKey]?: ReceiptState };
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}
function failed(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "ok" in value &&
    value.ok === false
  );
}
export function walletOperation<R>(
  owner: object,
  session: WalletSession,
  amount: unknown,
  kind: "debit" | "credit",
  meta: undefined,
  invoke: () => R,
): R;
export function walletOperation<R>(
  owner: object,
  session: WalletSession,
  amount: unknown,
  kind: "debit" | "credit",
  meta: WalletMetadata | undefined,
  invoke: () => PromiseLike<R>,
): Promise<R>;
export function walletOperation<R>(
  owner: object,
  session: WalletSession,
  amount: unknown,
  kind: "debit" | "credit",
  meta: WalletMetadata | undefined,
  invoke: () => R,
): R | Promise<Awaited<R>>;
export function walletOperation<R>(
  owner: object,
  session: WalletSession,
  amount: unknown,
  kind: "debit" | "credit",
  meta: WalletMetadata | undefined,
  invoke: () => R,
): R | Promise<Awaited<R>> {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0)
    throw new Error("Invalid wallet amount");
  if (!meta?.key && !meta?.operation) return invoke();
  const state = ((owner as ReceiptOwner)[stateKey] ||= {
    keys: new Map<string, Receipt>(),
    objects: new WeakMap<object, Map<string, Receipt>>(),
  });
  const scope = JSON.stringify([
    Number(session.agentId) || 0,
    Number(session.userId) || 0,
    session.currency || "CNY",
    kind,
  ]);
  const receipts = meta.operation
    ? state.objects.get(meta.operation) ||
      (() => {
        const map = new Map<string, Receipt>();
        state.objects.set(meta.operation!, map);
        return map;
      })()
    : state.keys;
  const key = meta.operation ? scope : JSON.stringify([scope, meta.key]);
  const previous = receipts.get(key);
  if (previous) {
    if (previous.amount !== amount) throw new Error("Wallet operation amount changed");
    const current = (result: unknown): unknown =>
      result && typeof result === "object" ? { ...result, balance: session.wallet } : result;
    // Receipts are heterogeneous; account/kind/operation identifies the same
    // invocation result contract. No receipt is widened to any.
    return (
      isPromiseLike(previous.value) ? previous.value.then(current) : current(previous.value)
    ) as R | Promise<Awaited<R>>;
  }
  const record: Receipt = { amount };
  receipts.set(key, record);
  try {
    const value = invoke();
    if (isPromiseLike(value)) {
      record.value = Promise.resolve(value).then(
        (result) => {
          if (failed(result)) receipts.delete(key);
          return result;
        },
        (error: unknown) => {
          receipts.delete(key);
          throw error;
        },
      );
    } else {
      record.value = value;
      if (failed(value)) receipts.delete(key);
    }
    return record.value as R | Promise<Awaited<R>>;
  } catch (error) {
    receipts.delete(key);
    throw error;
  }
}

export function bindBalance(session: WalletSession, account: WalletAccount): void {
  Object.defineProperty(session, "wallet", {
    configurable: true,
    enumerable: true,
    get: () => account.balance,
    set: (value: number) => {
      account.balance = value;
    },
  });
}

export function unavailable() {
  return Object.assign(new Error("Authoritative wallet mutations are not configured"), {
    code: "WALLET_UNAVAILABLE",
  });
}
