import type {
  WalletSession,
  WalletMetadata,
  CarrySource,
  CarryMethods,
  CarryMember,
  CarryTable,
  CarryRecord,
  CarryEntry,
  CarryStore,
} from "./types";
import { randomUUID } from "node:crypto";
import { walletOperation, isPromiseLike } from "./operations";

export const CARRY_TTL_MS = 300_000;
export const CARRY_RENEW_MS = 60_000;
const stateKey = Symbol.for("gogame.cash.carry");
const memberKey = Symbol.for("gogame.cash.carry.member");
interface CarryState {
  entries: Map<string, CarryEntry>;
  receipts: object;
  remote?: Map<string, CarryRecord>;
  store?: CarryStore;
}
type CarryOwner = object & { [stateKey]?: CarryState };
type BoundMember = CarryMember & { [memberKey]?: CarryEntry };
const accountKey = (s: WalletSession): string =>
  JSON.stringify([Number(s.agentId) || 0, Number(s.userId), s.currency || "CNY"]);
export const cashTableKey = (t: CarryTable): string =>
  `${Number(t.agentId) || 0}:${t.gameId}:${Number(t.roomId)}`;
export const hasCarry = (member: unknown): boolean =>
  member != null && Boolean((member as BoundMember)[memberKey]);
// Both the local and authoritative point accessors close over this binding.
// Keep its identity, token, revision and any active net hand intact.
export function rebindCarrySession(
  member: object, table: object, session: WalletSession, token: string | undefined,
): boolean {
  const binding = (member as BoundMember)[memberKey];
  if (!binding) return true;
  if (binding.token !== token || binding.table !== table || binding.released || binding.expired ||
      binding.pendingDeparture || accountKey(binding.session) !== accountKey(session)) return false;
  binding.session = session;
  return true;
}

const fail = (message: string) => Object.assign(new Error(message), { code: "CARRY_CONFLICT" });
function money(amount: unknown): asserts amount is number {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0)
    throw new Error("Invalid carry amount");
}

// This model is shared by local wallets and the RPC facade. A carry is a
// reservation inside the account balance, never a second money balance.
export function enableCarry<W extends CarrySource>(
  wallet: W,
  owner: object = wallet,
): W & CarryMethods {
  if (wallet.carryEnabled) return wallet as W & CarryMethods;
  const state = ((owner as CarryOwner)[stateKey] ||= {
    entries: new Map<string, CarryEntry>(),
    receipts: {},
    remote: new Map<string, CarryRecord>(),
  });
  const remoteRecords = (state.remote ||= new Map<string, CarryRecord>());
  const missing = () => {
    throw new Error("Wallet money operations unavailable");
  };
  const debit = wallet.debit?.bind(wallet) || missing,
    credit = wallet.credit?.bind(wallet) || missing;
  const load = wallet.load?.bind(wallet);
  function bindSession(session: WalletSession): void {
    Object.defineProperties(session, {
      carryAmount: { configurable: true, enumerable: true, get: () => amountOf(session) },
      availableBalance: { configurable: true, enumerable: true, get: () => available(session) },
    });
  }
  function current(session: WalletSession): CarryEntry | null {
    const key = accountKey(session),
      entry = state.entries.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      state.entries.delete(key);
      entry.expired = true;
      return null;
    }
    return entry || null;
  }
  function live(entry: CarryEntry): void {
    if (entry.released || entry.expired || current(entry.session) !== entry)
      throw fail("带入凭证已过期，请重新入座");
  }
  function touch(entry: CarryEntry): void {
    live(entry);
    entry.expiresAt = Date.now() + CARRY_TTL_MS;
  }
  function remote(session: WalletSession): CarryRecord | null | undefined {
    const record = remoteRecords.get(accountKey(session));
    if (record && record.expiresAt <= Date.now()) {
      remoteRecords.delete(accountKey(session));
      return null;
    }
    return record;
  }
  function amountOf(session: WalletSession) {
    return current(session)?.amount ?? remote(session)?.amount ?? 0;
  }
  function available(session: WalletSession) {
    return Math.max(0, Number(session.wallet || 0) - amountOf(session));
  }
  function bind(entry: CarryEntry, member: BoundMember): void {
    if (member[memberKey] === entry) return;
    Object.defineProperty(member, memberKey, { value: entry, configurable: true });
    Object.defineProperty(member, "point", {
      configurable: true,
      enumerable: true,
      get: () => entry.amount,
      set: (value: unknown) => {
        money(value);
        if (entry.released && value === entry.amount) return;
        live(entry);
        const delta = value - entry.amount;
        if (!delta) {
          touch(entry);
          return;
        }
        const paid =
          delta < 0
            ? debit(entry.session, -delta, { carryToken: entry.token })
            : credit(entry.session, delta, { carryToken: entry.token });
        if (isPromiseLike(paid))
          throw new Error("Cash point mutations require an atomic cash transaction adapter");
        if (!paid || paid.ok !== true) throw fail("带入筹码变更失败");
        entry.amount = value;
        touch(entry);
      },
    });
    member.carryMode = "reservation";
  }
  const methods: CarryMethods = {
    carryEnabled: true,
    setCarryStore(store) {
      state.store = store;
    },
    async refreshCarry(session: WalletSession) {
      if (!state.store) return this.carryRecord(session);
      const record = await state.store.get(session);
      if (record) remoteRecords.set(accountKey(session), record);
      else remoteRecords.delete(accountKey(session));
      return record;
    },
    async checkCashEntry(session: WalletSession, table: CarryTable) {
      const record = await this.refreshCarry(session);
      if (record && record.tableKey !== cashTableKey(table))
        throw fail("当前仍有其他棋牌桌带入，请先离座");
      return this.assertCashEntry(session, table);
    },
    async load(session: WalletSession) {
      await load?.(session);
      if (session) bindSession(session);
      return session;
    },
    available,
    carryRecord(session: WalletSession) {
      const entry = current(session) || remote(session);
      return entry
        ? {
            tableKey: entry.tableKey,
            token: entry.token,
            amount: entry.amount,
            expiresAt: entry.expiresAt,
            ttlMs: CARRY_TTL_MS,
          }
        : null;
    },
    assertCashEntry(session: WalletSession, table: CarryTable) {
      const entry = current(session);
      if (entry && entry.tableKey !== cashTableKey(table))
        throw fail("当前仍有其他棋牌桌带入，请先离座");
      return entry;
    },
    reserveCarry(session: WalletSession, member: BoundMember, table: CarryTable, amount: unknown) {
      money(amount);
      if (wallet.mode === "online")
        throw Object.assign(
          new Error("Authoritative cash reservation transactions are not configured"),
          { code: "WALLET_UNAVAILABLE" },
        );
      if (session.bot || table.mtt || Number(table.roomType) === 101)
        throw new Error("Cash reservation is only for human cash seats");
      bindSession(session);
      let entry = this.assertCashEntry(session, table);
      if (entry && member[memberKey] !== entry) throw fail("已有带入，请恢复原座位");
      if (amount > available(session)) return { ok: false, balance: session.wallet };
      if (!entry) {
        entry = {
          token: randomUUID(),
          tableKey: cashTableKey(table),
          amount: 0,
          session,
          table,
          expiresAt: Date.now() + CARRY_TTL_MS,
        };
        state.entries.set(accountKey(session), entry);
        bind(entry, member);
      }
      entry.amount += amount;
      touch(entry);
      return { ok: true, balance: session.wallet, carry: entry.amount };
    },
    transferCarry(session, from, member: BoundMember, to, next: BoundMember) {
      const entry = member[memberKey];
      if (wallet.mode === "online" || !entry || entry !== current(session) ||
          entry.session !== session || entry.table !== from || !entry.amount ||
          next.uid !== member.uid || next.point !== entry.amount || entry.pendingDeparture)
        throw fail("Seat cannot change tables");
      const replacement = {
        ...entry, table: to, tableKey: cashTableKey(to), token: randomUUID(),
        expiresAt: Date.now() + CARRY_TTL_MS,
      };
      bind(replacement, next);
      state.entries.set(accountKey(session), replacement);
      entry.amount = 0;
      entry.released = true;
    },
    releaseCarry(
      session: WalletSession,
      member: BoundMember | undefined,
      amount: unknown = member?.point || 0,
      keepOwner = false,
    ) {
      const entry = member?.[memberKey];
      if (!entry) return false;
      money(amount);
      // Expired/replaced seats cannot delete a newer lease or credit money.
      if (entry.expired || entry.released || current(session) !== entry) return true;
      if (amount > entry.amount) throw fail("带出超过当前带入值");
      entry.amount -= amount;
      if (keepOwner) {
        entry.pendingDeparture = true;
        touch(entry);
      } else if (entry.amount === 0) {
        state.entries.delete(accountKey(session));
        entry.released = true;
      } else touch(entry);
      return true;
    },
    renewCarry(member: BoundMember) {
      const entry = member?.[memberKey];
      if (!entry || entry.released) return;
      live(entry);
      if (entry.expiresAt - Date.now() <= CARRY_TTL_MS - CARRY_RENEW_MS) touch(entry);
    },
    guardCashTable(table: CarryTable) {
      if (table.carryFault) throw fail("牌桌带入已失效，等待恢复处理");
      const members = new Set<CarryMember>([
        ...(table.members || []),
        ...(table.hand?.participants || []),
        ...(table.hand?.statsPlayers || []).map((p) => p.member || p),
      ]);
      try {
        for (const member of members) if (hasCarry(member)) this.renewCarry(member);
      } catch (error) {
        table.carryFault = error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
    releaseFinishedCarries(table: CarryTable) {
      if (table.hand || table.phase === "playing") return;
      for (const entry of state.entries.values())
        if (entry.table === table && entry.pendingDeparture) {
          live(entry);
          state.entries.delete(accountKey(entry.session));
          entry.amount = 0;
          entry.released = true;
        }
    },
    debit(session: WalletSession, amount: unknown, meta?: WalletMetadata) {
      if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0)
        throw new Error("Invalid wallet amount");
      return walletOperation(state.receipts, session, amount, "debit", meta, () => {
        if (amount > available(session)) return { ok: false, balance: session.wallet };
        return debit(session, amount, meta);
      });
    },
  };
  return Object.assign(wallet, methods);
}
