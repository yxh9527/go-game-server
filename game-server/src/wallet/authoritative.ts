import type {
  WalletSession,
  WalletResult,
  WalletBalanceResult,
  FinanceCarry,
  FinanceSettlementInput,
  FinanceSettlementResult,
  FinanceNetInput,
  CashIdentity,
  CashCarry,
  CashObservation,
  CachedCashAccount,
  CashStepKind,
  CashRequest,
  CashResponse,
  CashRpc,
  AuthorityMember,
  AuthorityRound,
  AuthorityTable,
  CashBinding,
  CashReport,
  FinanceAction,
  CashTransaction,
  CashOperationContext,
  AuthorityState,
  AuthorityRuntime,
  StageOptions,
  AuthorityMetadata,
  BankerTransfer,
  BankerFinanceResult,
  FinanceController,
  SeatBook,
  SeatFinanceResult,
} from "./types";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { MAX_CASH_ACCOUNTS, MAX_CASH_STEPS } from "../../../shared/cash-limits";
import {
  authorizedSeatFundingMode,
  seatFundingOf,
  type SeatFundingMode,
} from "../core/seat/funding-policy";
import {
  SEAT_LIABILITY_CAP_ROOM_TYPES,
  estimateSeatLiabilityScore,
} from "./round-finance";

const ownerKey = Symbol.for("gogame.authoritative.cash");
const memberKey = Symbol.for("gogame.cash.carry.member");
type BoundMember = AuthorityMember & { [memberKey]?: CashBinding };
const TTL = 300000,
  RENEW = 60000;
const hundredLotteryTypes = [50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62];
const bankerNetRoomTypes = [31, 58, 59];
const identity = (s: WalletSession): string =>
  JSON.stringify([Number(s.agentId), Number(s.userId), s.currency || "CNY"]);
const accountOf = (s: WalletSession): CashIdentity => ({
  agentId: Number(s.agentId),
  userId: Number(s.userId),
  currency: s.currency || "CNY",
});
const tableKey = (t: AuthorityTable): string =>
  `${Number(t.agentId)}:${t.gameId}:${Number(t.roomId)}`;
const fail = (message: string) =>
  Object.assign(new Error(message), { code: "CARRY_CONFLICT", status: 409 });

// Finance authorizes a game's locked choice independently. A missing policy,
// forged public field or misconfigured release must never bypass funded bets.
function authorizedSeatFunding(table: AuthorityTable): SeatFundingMode | undefined {
  const type = Number(table.roomType);
  const mode = seatFundingOf(table);
  if (mode !== authorizedSeatFundingMode(type, table.playMode))
    throw fail("Seat funding policy does not match the authorized Lottery route");
  return mode;
}
function validMoney(n: unknown): asserts n is number {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
    throw new Error("Invalid wallet amount");
}
function errorInfo(error: unknown): {
  code?: unknown;
  status?: unknown;
  message?: unknown;
  uncertain?: boolean;
  cashTransactionId?: string;
} {
  return error !== null && (typeof error === "object" || typeof error === "function") ? error : {};
}
const uncertainCommit = (error: unknown): boolean => {
  const e = errorInfo(error);
  return (
    ![3, 5, 7, 8, 9, 12, 16].includes(Number(e.code)) &&
    ([1, 2, 4, 13, 14].includes(Number(e.code)) ||
      [502, 503, 504].some((status) => status === e.status) ||
      ["ECONNRESET", "ETIMEDOUT", "EPIPE"].some((code) => code === e.code))
  );
};

export function createAuthoritativeWallet(rpc: CashRpc) {
  const state: AuthorityState<BoundMember> = ((
    rpc.common as typeof rpc.common & { [ownerKey]?: AuthorityState<BoundMember> }
  )[ownerKey] ||= {
    context: new AsyncLocalStorage<CashTransaction>(),
    accounts: new Map<string, CachedCashAccount>(),
    members: new Set<BoundMember>(),
    tail: Promise.resolve(),
    readSerial: 0,
    bankerNetTypes: new Set<number>(),
  });
  state.readSerial ??= 0;
  state.bankerNetTypes ||= new Set<number>(state.bankerNetEnabled ? bankerNetRoomTypes : []);
  function retainedSessions(table: AuthorityTable, includeDetached = false): WalletSession[] {
    const list: (WalletSession | undefined)[] = [...(table.playerSessions?.values() || [])];
    const participants: BoundMember[] = [
      ...(table.members || []),
      ...(table.hand?.participants || []),
      ...(table.hand?.statsPlayers || []),
    ].map((p) => p.member || p);
    for (const member of participants) if (member[memberKey]) list.push(member[memberKey].session);
    // Wallet-funded casino chairs and observer wagers don't have a carry.
    // Refresh them even if the owning socket is gone when the dealer settles.
    if (Number(table.roomType) === 31 && table.playMode === 1) {
      for (const member of participants) list.push(member.casinoWalletSession);
      for (const wager of table.hand?.sideWagers?.values() || []) list.push(wager.session);
    }
    // Whole-server transactions already include state.members once.
    if (includeDetached) {
      for (const member of state.members)
        if (member[memberKey]?.table === table) list.push(member[memberKey].session);
    }
    for (const bankers of [table.hundredBankers, table.casinoBankers]) {
      for (const entry of bankers?.entries || []) list.push(entry.session);
      for (const refund of bankers?.refunds || []) list.push(refund.session || refund.e?.session);
    }
    return list.filter((s): s is WalletSession => Boolean(s && !s.bot && s.userId && s.agentId));
  }
  function tx(): CashTransaction | null {
    const t = state.context.getStore();
    return t && !t.closed ? t : null;
  }
  function markAccount(t: CashTransaction, session: WalletSession): string {
    const key = identity(session);
    if (!t.keys.has(key)) t.keys.set(key, t.keys.size + 1);
    return key;
  }
  function queueFinance(
    action: FinanceAction,
    wager?: { table: AuthorityTable; round: AuthorityRound },
    context?: CashOperationContext,
  ): void {
    const t = requireTransaction();
    t.financeActions.push(action);
    t.ordered.push({ action, wager, context });
  }
  function withFinalReports<T extends { session: WalletSession; record?: unknown }>(
    table: AuthorityTable,
    items: readonly T[],
  ): readonly T[] {
    const reports = tx()?.finalReports?.get(table);
    if (!reports) return items;
    return items.map((item) => {
      const report = reports.get(Number(item.session.userId));
      if (!report) return item;
      const original =
        item.record && typeof item.record === "object" && !Array.isArray(item.record)
          ? item.record
          : { gameResult: item.record ?? null };
      return { ...item, record: { ...original, completedDisplayReport: report } };
    });
  }
  function requireTransaction(): CashTransaction {
    const current = tx();
    if (!current)
      throw Object.assign(new Error("Authoritative money requires a managed game transaction"), {
        code: "WALLET_UNAVAILABLE",
      });
    return current;
  }
  function financeController(): FinanceController {
    if (!state.finance) throw new Error("Lottery controller is unavailable");
    return state.finance;
  }
  function view(session: WalletSession): CachedCashAccount {
    const key = identity(session),
      t = tx(),
      stored = state.accounts.get(key);
    if (t?.entryOnly && !t.loadedAccounts.has(key))
      throw fail("Cash account was not refreshed for room entry");
    if (!stored) throw new Error("Load authoritative cash account before use");
    if (!t) return stored;
    if (!t.accounts.has(key))
      t.accounts.set(key, { ...stored, carry: stored.carry ? { ...stored.carry } : null });
    return t.accounts.get(key)!;
  }
  function accountObservation(
    account: CashIdentity,
    result: CashObservation,
    startedAt: number,
    serial: number,
  ): CachedCashAccount {
    if (!Number.isSafeInteger(result.balance) || result.balance < 0)
      throw new Error("Invalid authoritative wallet balance");
    const carry = result.carry;
    if (
      carry != null &&
      (!Number.isSafeInteger(carry.amount) ||
        carry.amount < 0 ||
        carry.amount > result.balance ||
        !Number.isSafeInteger(carry.revision) ||
        carry.revision < 0 ||
        typeof carry.token !== "string" ||
        !carry.token ||
        typeof carry.tableKey !== "string" ||
        !carry.tableKey ||
        !Number.isSafeInteger(result.ttlMs) ||
        result.ttlMs < 0)
    )
      throw new Error("Invalid authoritative carry lease");
    const value = {
      ...account,
      revision: result.revision,
      balance: result.balance,
      carry: result.carry || null,
      expiresAt: result.carry ? startedAt + result.ttlMs : 0,
      observedRead: serial,
    };
    if (!Number.isSafeInteger(value.revision) || value.revision < 0)
      throw new Error("Invalid authoritative cash revision");
    return value;
  }
  function cacheObservation(value: CachedCashAccount, committed = false): CachedCashAccount {
    const key = identity(value),
      serial = value.observedRead;
    const current = state.accounts.get(key);
    // A reply cannot undo a later confirmed commit or a newer read of the
    // same revision (including an already-expired carry lease).
    // A commit acknowledgement is a snapshot taken before its reply arrives.
    // A read already observing that revision can also know its lease expired.
    if (
      current &&
      (value.revision < current.revision ||
        (value.revision === current.revision &&
          (committed || (current.observedRead || 0) > serial)))
    )
      return current;
    if (
      current &&
      value.revision === current.revision &&
      value.carry &&
      current.carry &&
      value.carry.token === current.carry.token &&
      value.carry.tableKey === current.carry.tableKey
    )
      value.expiresAt = Math.min(value.expiresAt, current.expiresAt);
    state.accounts.set(key, value);
    return value;
  }
  async function read(session: WalletSession) {
    const account = accountOf(session),
      key = identity(session),
      startedAt = Date.now(),
      serial = ++state.readSerial;
    const result = await rpc.common.cashRead(account);
    if (identity(session) !== key) throw fail("资金查询账户已变化，请重新加载钱包");
    const observed = cacheObservation(accountObservation(account, result, startedAt, serial));
    tx()?.loadedAccounts.add(key);
    return observed;
  }
  function attach(session: WalletSession): void {
    Object.defineProperties(session, {
      wallet: {
        configurable: true,
        enumerable: true,
        get: () => view(session).balance,
        set: (value: unknown) => {
          if (value !== view(session).balance)
            throw new Error("Balance snapshots cannot mutate authoritative money");
        },
      },
      carryAmount: {
        configurable: true,
        enumerable: true,
        get: () => view(session).carry?.amount || 0,
      },
      availableBalance: {
        configurable: true,
        enumerable: true,
        get: () => view(session).balance - (view(session).carry?.amount || 0),
      },
    });
  }
  function stage(
    session: WalletSession,
    kind: CashStepKind,
    amount: number,
    options: StageOptions = {},
  ) {
    const t = tx();
    if (!t)
      throw Object.assign(new Error("Authoritative money requires a managed game transaction"), {
        code: "WALLET_UNAVAILABLE",
      });
    const value = view(session),
      key = identity(session);
    if (
      state.finance &&
      ["debit", "credit", "carryDelta"].includes(kind) &&
      (!options.financeTable || wallet.lotteryFor(options.financeTable))
    )
      t.unsupportedFinance = true;
    if (t.steps.length >= MAX_CASH_STEPS || (!t.keys.has(key) && t.keys.size >= MAX_CASH_ACCOUNTS))
      throw Object.assign(new Error("资金事务容量超限，未提交本批操作"), {
        code: "CASH_CAPACITY_EXCEEDED",
        status: 413,
      });
    if (!t.keys.has(key)) t.keys.set(key, t.keys.size + 1);
    const step = {
      id: "op-" + randomUUID(),
      account: t.keys.get(key)!,
      kind,
      amount,
      ...options.fields,
    };
    t.steps.push(step);
    t.ordered.push({ step });
    return value;
  }
  function lease(member: BoundMember | undefined, strict = true) {
    const binding = member?.[memberKey];
    if (!binding) return null;
    const value = view(binding.session),
      carry = value.carry;
    if (binding.released) return null;
    if (!carry || carry.token !== binding.token || value.expiresAt <= Date.now()) {
      if (!strict) return null;
      throw fail("带入凭证已过期，请重新入座");
    }
    return { binding, value, carry };
  }
  function fundedLease(member: BoundMember) {
    const current = lease(member);
    if (!current) throw fail("座位已带出");
    return current;
  }
  function bankerLease(table: AuthorityTable, session: WalletSession, member?: BoundMember) {
    const current = lease(member, false);
    if (
      !current ||
      current.binding.table !== table ||
      current.carry.tableKey !== current.binding.tableKey ||
      identity(current.binding.session) !== identity(session)
    )
      throw fail("Banker collateral is not funded");
    return current;
  }
  function fields(binding: CashBinding, carry: CashCarry): FinanceCarry {
    return { token: binding.token, tableKey: binding.tableKey, revision: carry.revision };
  }
  function activeLottery(table: AuthorityTable): FinanceController | null {
    return state.finance && state.financeTypes!.has(Number(table?.roomType)) ? state.finance : null;
  }
  function seatLotteryFunding(table: AuthorityTable): SeatFundingMode | undefined {
    return activeLottery(table) ? authorizedSeatFunding(table) : undefined;
  }
  function bind(
    session: WalletSession,
    member: BoundMember,
    table: AuthorityTable,
    token: string,
  ): CashBinding {
    const binding: CashBinding = {
      ...member[memberKey],
      session,
      table,
      tableKey: tableKey(table),
      token,
    };
    Object.defineProperty(member, memberKey, { value: binding, configurable: true });
    state.members.add(member);
    Object.defineProperty(member, "point", {
      configurable: true,
      enumerable: true,
      get: () => {
        const l = lease(member, false);
        if (!l) return 0;
        const book = binding.netHand?.lotterySeatBooks?.get(Number(member.uid));
        return book?.netActive ? book.point : l.carry.amount;
      },
      set: (value: unknown) => {
        validMoney(value);
        const l = lease(member);
        if (!l) {
          if (value === 0) return;
          throw fail("座位已带出");
        }
        const shadow = binding.netHand?.lotterySeatBooks?.get(Number(member.uid));
        const delta = value - (shadow?.netActive ? shadow.point : l.carry.amount);
        if (!delta) return;
        const funding = seatLotteryFunding(table);
        if (funding === "carry-net") {
          if (!shadow?.netActive)
            throw fail("A registered seat hand is required for net transfers");
          shadow.point = value;
          return;
        }
        if (l.value.balance + delta < 0 || !Number.isSafeInteger(l.value.balance + delta))
          throw fail("余额不足");
        if (funding) {
          const hand = table.hand;
          if (!hand) throw fail("A live financial hand is required for seat chip changes");
          const book = seatBook(hand, member, session),
            t = requireTransaction();
          markAccount(t, session);
          if (delta < 0) {
            if (book.payout) throw fail("Seat payouts cannot be wagered before settlement");
            const carry = {
                token: l.carry.token,
                tableKey: l.carry.tableKey,
                revision: l.carry.revision,
              },
              operation = {};
            queueFinance(
              () =>
                financeController().bet(
                  table,
                  hand,
                  session,
                  [{ areaId: "seat", amount: -delta }],
                  operation,
                  carry,
                ),
              undefined,
              { operation: "bet", table, round: hand },
            );
            book.bet -= delta;
            l.carry.revision++;
          } else {
            if (!book.payout) {
              book.creditCarry = {
                token: l.carry.token,
                tableKey: l.carry.tableKey,
                revision: l.carry.revision,
              };
              l.carry.revision++;
            }
            book.payout += delta;
            t.financeCredits = true;
          }
          l.value.balance += delta;
          l.carry.amount = value;
          l.value.expiresAt = Date.now() + TTL;
          return;
        }
        stage(session, "carryDelta", delta, {
          fields: fields(binding, l.carry),
          financeTable: table,
        });
        l.value.balance += delta;
        l.carry.amount = value;
        l.carry.revision++;
        l.value.expiresAt = Date.now() + TTL;
      },
    });
    member.carryMode = "reservation";
    return binding;
  }
  function seatBook(
    hand: AuthorityRound,
    member: AuthorityMember,
    session: WalletSession,
  ): SeatBook {
    hand.lotterySeatBooks ||= new Map();
    // Registered members expose a numeric point getter installed by bind().
    if (!hand.lotterySeatBooks.has(Number(member.uid)))
      hand.lotterySeatBooks.set(Number(member.uid), {
        member,
        session,
        bet: 0,
        payout: 0,
        point: member.point!,
        opening: member.point!,
      });
    return hand.lotterySeatBooks.get(Number(member.uid))!;
  }
  function installSeatFinance(table: AuthorityTable) {
    table.beginSeatFinance = (hand, players) => {
      const funding = seatLotteryFunding(table);
      if (!funding || funding === "wallet") return;
      financeController().identity(table, hand);
      const liabilityItems: FinanceSettlementInput[] = [];
      for (const player of players) {
        const member: BoundMember = player.member || player,
          binding = member[memberKey];
        if (!binding) continue;
        const book = seatBook(hand, member, binding.session);
        if (funding === "carry-net" && !book.registered) {
          book.registered = true;
          book.netActive = true;
          binding.netHand = hand;
          const l = fundedLease(member),
            carry = {
              token: l.carry.token,
              tableKey: l.carry.tableKey,
              revision: l.carry.revision,
            },
            operation = {};
          markAccount(requireTransaction(), binding.session);
          queueFinance(
            () =>
              financeController().bet(
                table,
                hand,
                binding.session,
                [{ areaId: "seat-participant", amount: 0 }],
                operation,
                carry,
              ),
            undefined,
            { operation: "bet", table, round: hand },
          );
          if (SEAT_LIABILITY_CAP_ROOM_TYPES.has(Number(table.roomType))) {
            const opening = Number(
              Number.isSafeInteger(player.openingPoint) ? player.openingPoint : member.point,
            );
            liabilityItems.push({ session: binding.session, payout: opening });
          }
        }
      }
      if (
        funding === "carry-net" &&
        SEAT_LIABILITY_CAP_ROOM_TYPES.has(Number(table.roomType)) &&
        liabilityItems.length
      ) {
        const liability = estimateSeatLiabilityScore(players);
        if (liability > 0) {
          const outcome = {
            kind: "liability-cap",
            roomId: table.roomId,
            inning: table.currentInning,
            liability,
          };
          const log = requireTransaction().log;
          queueFinance(
            async () => {
              try {
                const reserved = await financeController().reserveLiabilityCap(
                  table,
                  hand,
                  liabilityItems,
                  outcome,
                );
                hand.seatLiabilityReservationId = reserved.reservationId;
              } catch (error) {
                // Pragmatic: keep the hand; settle without cap may still hit CanFundSeatNet.
                log?.error?.(
                  "seat liability cap reserve failed",
                  error instanceof Error ? error.message : String(error),
                );
              }
            },
            undefined,
            { operation: "reserveLiabilityCap", table, round: hand },
          );
        }
      }
    };
    table.finishSeatFinance = (hand, results, publicResult) => {
      const funding = seatLotteryFunding(table);
      if (!funding || funding === "wallet") return;
      const financial: FinanceSettlementInput[] = [];
      if (funding === "carry-net") {
        const netFinancial: FinanceNetInput[] = [];
        const t = requireTransaction();
        t.financeSettlement = true;
        for (const result of results) {
          const book = hand.lotterySeatBooks?.get(Number(result.uid));
          if (!book) continue;
          const score = Number(result.score),
            l = fundedLease(book.member);
          if (!Number.isSafeInteger(score) || book.point - book.opening !== score)
            throw fail("Seat net result does not match room chips");
          const carry = {
            token: l.carry.token,
            tableKey: l.carry.tableKey,
            revision: l.carry.revision,
          };
          if (
            l.value.balance + score < 0 ||
            !Number.isSafeInteger(l.value.balance + score) ||
            l.carry.amount + score < 0
          )
            throw fail("Seat net transfer exceeds funded liability");
          l.value.balance += score;
          l.carry.amount += score;
          l.carry.revision++;
          l.value.expiresAt = Date.now() + TTL;
          book.netActive = false;
          markAccount(t, book.session);
          netFinancial.push({
            session: book.session,
            score,
            pump: Number(result.take || result.tax || 0),
            carry,
            record: JSON.parse(JSON.stringify(result)),
          });
        }
        const outcome = hand.seatReserveOutcome || {
          roomId: table.roomId,
          inning: table.currentInning,
          results: JSON.parse(JSON.stringify(results)),
        };
        queueFinance(
          () =>
            state.finance!.settleNet(table, hand, withFinalReports(table, netFinancial), outcome),
          undefined,
          { operation: "settleNet", table, round: hand },
        );
        return;
      }
      for (const result of results) {
        const book = hand.lotterySeatBooks?.get(Number(result.uid));
        if (!book) continue;
        if (!book.bet && !book.payout) continue;
        if (!book.bet && book.payout) throw fail("A seat payout has no accepted wagers");
        if (
          Number(result.xiaZhuData) !== book.bet ||
          Number(result.score) !== book.payout - book.bet
        )
          throw fail("Seat settlement does not match actual wager and payout");
        // A folded hand may finish after its uncommitted stack has moved.
        // Only a zero-credit result can close against the original wager binding.
        let carry = book.foldedCarry;
        if (carry) {
          if (book.payout !== 0 || book.creditCarry || Number(result.score) !== -book.bet)
            throw fail("A transferred seat cannot receive a payout");
        } else {
          const l = fundedLease(book.member);
          carry = book.creditCarry || fields(l.binding, l.carry);
        }
        financial.push({
          session: book.session,
          payout: book.payout,
          pump: Number(result.tax || 0),
          carry,
          record: JSON.parse(JSON.stringify(result)),
        });
      }
      wallet.settleLottery(
        table,
        hand,
        financial,
        hand.seatReserveOutcome || {
          roomId: table.roomId,
          inning: table.currentInning,
          results: JSON.parse(JSON.stringify(results)),
          publicResult: publicResult == null ? null : JSON.parse(JSON.stringify(publicResult)),
        },
      );
    };
  }
  function deliverCommitted(t: CashTransaction): void {
    t.closed = true;
    const failed = (error: unknown): void => {
      // Notification failure is not financial uncertainty. Even a broken
      // logger must not send a confirmed transaction through game rollback.
      try {
        t.log?.error?.(
          "confirmed game action notification failed",
          errorInfo(error).message || String(error),
        );
      } catch {}
    };
    const deliveries = t.deliveries.splice(0);
    for (const deliver of deliveries) {
      try {
        const sent = deliver();
        if (
          sent &&
          (typeof sent === "object" || typeof sent === "function") &&
          "then" in sent &&
          typeof sent.then === "function"
        )
          Promise.resolve(sent).catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  }
  function publish(
    result: CashResponse,
    t: CashTransaction,
    startedAt: number,
    serial: number,
  ): void {
    const invalid = () => {
      throw Object.assign(
        new Error("Authoritative cash commit response is incomplete or inconsistent"),
        { code: "CASH_COMMIT_RESPONSE_INVALID", status: 503 },
      );
    };
    if (!Array.isArray(result?.accounts) || result.accounts.length !== t.request!.accounts.length)
      invalid();
    const expected = new Map(t.request!.accounts.map((a) => [identity(a), a])),
      seen = new Set<string>();
    for (const account of result.accounts) {
      const key = identity(account),
        before = expected.get(key),
        draft = t.accounts.get(key)!;
      if (
        !before ||
        seen.has(key) ||
        !Number.isSafeInteger(account.balance) ||
        account.balance < 0 ||
        account.balance !== draft.balance ||
        !Number.isSafeInteger(account.revision) ||
        account.revision !== before.revision + 1
      )
        invalid();
      const carry = account.carry;
      if (
        Boolean(carry) !== Boolean(draft.carry) ||
        (carry &&
          (["amount", "revision", "token", "tableKey"] as const).some(
            (field) => carry[field] !== draft.carry![field],
          ))
      )
        invalid();
      if (
        carry != null &&
        (!Number.isSafeInteger(carry.amount) ||
          carry.amount < 0 ||
          carry.amount > account.balance ||
          !Number.isSafeInteger(carry.revision) ||
          carry.revision < 0 ||
          typeof carry.token !== "string" ||
          !carry.token ||
          typeof carry.tableKey !== "string" ||
          !carry.tableKey ||
          !Number.isSafeInteger(account.ttlMs) ||
          account.ttlMs <= 0)
      )
        invalid();
      seen.add(key);
    }
    for (const a of result.accounts)
      cacheObservation(accountObservation(accountOf(a), a, startedAt, serial), true);
    deliverCommitted(t);
  }
  async function commit(t: CashTransaction): Promise<void> {
    if (t.financeActions.length) {
      if (t.steps.some((step) => !["reserve", "renew", "release"].includes(step.kind)))
        throw Object.assign(
          new Error("Cannot mix cash mutations with Lottery in one game action"),
          { code: "FINANCE_MIXED_TRANSACTION", status: 409 },
        );
      let wrote = false,
        cashWritten = false,
        cashMutationAttempted = false,
        attempted = 0,
        currentOperation: CashTransaction["ordered"][number] | undefined;
      try {
        for (const operation of t.ordered) {
          currentOperation = operation;
          if (operation.step) {
            const step = operation.step,
              original = t.request!.accounts[step.account - 1],
              actual = await rpc.common.cashRead(original);
            cashMutationAttempted = true;
            const result = await rpc.common.cashApply({
              id: "carry-" + randomUUID(),
              accounts: [{ ...accountOf(original), revision: actual.revision }],
              steps: [{ ...step, account: 1 }],
            });
            wrote = true;
            cashWritten = true;
            if (!Array.isArray(result?.accounts) || result.accounts.length !== 1)
              throw Object.assign(new Error("Carry mutation response is incomplete"), {
                status: 503,
              });
            attempted++;
            currentOperation = undefined;
            continue;
          }
          const receipt = await operation.action();
          if (receipt && typeof receipt === "object" && "ok" in receipt && receipt.ok === false) {
            throw Object.assign(new Error("Lottery rejected wager"), {
              code: "FINANCE_WAGER_REJECTED",
              status: 409,
            });
          }
          wrote = true;
          attempted++;
          currentOperation = undefined;
        }
        const accounts: CachedCashAccount[] = [];
        for (const [key, draft] of t.accounts) {
          const startedAt = Date.now(),
            serial = ++state.readSerial;
          const actual = await rpc.common.cashRead(accountOf(draft));
          if (
            actual.balance !== draft.balance ||
            Boolean(actual.carry) !== Boolean(draft.carry) ||
            (actual.carry &&
              (["amount", "revision", "token", "tableKey"] as const).some(
                (field) => actual.carry![field] !== draft.carry![field],
              )) ||
            !Number.isSafeInteger(actual.revision) ||
            actual.revision < 0
          )
            throw Object.assign(new Error("Lottery balance disagrees with staged game action"), {
              code: "FINANCE_BALANCE_MISMATCH",
              status: 503,
            });
          accounts.push(accountObservation(accountOf(draft), actual, startedAt, serial));
        }
        for (const a of accounts) cacheObservation(a);
        deliverCommitted(t);
        return;
      } catch (error) {
        const info = errorInfo(error);
        if (
          info.uncertain ||
          wrote ||
          cashWritten ||
          (cashMutationAttempted && uncertainCommit(error))
        )
          info.uncertain = true;
        const operationContext =
            currentOperation && "context" in currentOperation
              ? currentOperation.context
              : undefined,
          table = operationContext?.table || currentOperation?.wager?.table,
          cause = error instanceof Error ? error.cause : undefined;
        try {
          t.log?.error?.(
            JSON.stringify({
              event: info.uncertain
                ? "cash-commit-confirmation-lost"
                : "cash-transaction-preflight-failed",
              at: new Date().toISOString(),
              transactionId: t.request?.id || "",
              operation: operationContext?.operation || currentOperation?.step?.kind || "unknown",
              operationIndex: attempted,
              externalWriteAttempted: Boolean(
                wrote ||
                cashWritten ||
                info.uncertain ||
                (cashMutationAttempted && uncertainCommit(error)),
              ),
              room: table
                ? {
                    agentId: table.agentId,
                    roomId: table.roomId,
                    roomType: table.roomType,
                    inning: table.inning ?? table.currentInning,
                    gameRoomConfigId: table.cfg?.game_room_config_id ?? null,
                    financeLevel: table.cfg?.finance_level ?? null,
                  }
                : null,
              accounts: (t.request?.accounts || []).map(({ agentId, userId, currency }) => ({
                agentId,
                userId,
                currency,
              })),
              error: {
                name: error instanceof Error ? error.name : "Error",
                code: info.code || "",
                status: info.status || 0,
                message: String(info.message || error).slice(0, 1000),
                uncertain: Boolean(info.uncertain),
                ...(cause
                  ? {
                      cause: {
                        name: cause instanceof Error ? cause.name : "Error",
                        code:
                          cause !== null && typeof cause === "object" && "code" in cause
                            ? String(cause.code)
                            : "",
                        message: String(cause instanceof Error ? cause.message : cause).slice(
                          0,
                          1000,
                        ),
                      },
                    }
                  : {}),
              },
              cashSteps: t.steps.map(({ kind, account, amount }) => ({ kind, account, amount })),
            }),
          );
        } catch {
          // Logging must not replace the original transaction failure.
        }
        throw error;
      }
    }
    const startedAt = Date.now(),
      serial = ++state.readSerial;
    const result = await rpc.common.cashApply(t.request!);
    publish(result, t, startedAt, serial);
  }
  async function execute<T>(
    action: () => T | PromiseLike<T>,
    runtime: AuthorityRuntime,
    entryOnly: boolean,
  ): Promise<T> {
    const attached = new Map<string, WalletSession>();
    const include = (s: WalletSession | undefined): void => {
      if (s && !s.bot && s.userId && s.agentId) attached.set(identity(s), s);
    };
    // Login authenticates before wallet.load. Entry and disconnect paths
    // explicitly prepare the affected tables after resolving their identity.
    if (!entryOnly) {
      for (const s of runtime.registry!.sessions.values()) if (s.authenticated !== false) include(s);
      for (const member of state.members) include(member[memberKey]?.session);
      for (const table of runtime.registry!.tables.values())
        for (const s of retainedSessions(table)) include(s);
    }
    const loadedAccounts = new Set<string>();
    await Promise.all(
      [...attached].map(async ([key, session]) => {
        await read(session);
        loadedAccounts.add(key);
      }),
    );
    const t: CashTransaction = {
      entryOnly,
      accounts: new Map(),
      loadedAccounts,
      keys: new Map(),
      steps: [],
      ordered: [],
      financeActions: [],
      financeCredits: false,
      financeSettlement: false,
      deliveries: [],
      closed: false,
      log: runtime.log,
    };
    return state.context.run(t, async () => {
      try {
        let result: T;
        try {
          result = await action();
        } catch (error) {
          t.closed = true;
          throw error;
        }
        if (t.financeCredits && !t.financeSettlement) {
          t.closed = true;
          throw Object.assign(new Error("Lottery payout has no complete settlement"), {
            code: "FINANCE_SETTLEMENT_MISSING",
            status: 409,
          });
        }
        if (!t.steps.length && !t.financeActions.length) {
          deliverCommitted(t);
          return result;
        }
        if (t.unsupportedFinance) {
          t.closed = true;
          throw Object.assign(new Error("This monetary action has no Lottery adapter"), {
            code: "FINANCE_ACTION_UNSUPPORTED",
            status: 503,
          });
        }
        // Submit against the exact revision used to calculate the staged action.
        // An unrelated refresh cannot upgrade this transaction's concurrency token.
        t.request = {
          id: "tx-" + randomUUID(),
          accounts: [...t.keys.keys()].map((k) => ({
            ...accountOf(t.accounts.get(k)!),
            revision: t.accounts.get(k)!.revision,
          })),
          steps: t.steps,
        };
        await commit(t);
        return result;
      } finally {
        t.closed = true;
        attached.clear();
      }
    });
  }
  const wallet = {
    mode: "online",
    carryEnabled: true,
    authoritative: true,
    guardExternalMoney(session: WalletSession): void {
      if (tx())
        throw new Error("External ticket authority cannot run inside a staged cash transaction");
    },
    get lottery() {
      return state.finance;
    },
    get bankerNetEnabled() {
      return state.bankerNetTypes!.size > 0;
    },
    bankerNetEnabledFor(table: AuthorityTable): boolean {
      return state.bankerNetTypes!.has(Number(table.roomType));
    },
    lotteryFor(table: AuthorityTable): FinanceController | null | undefined {
      const provider = activeLottery(table);
      if (provider) authorizedSeatFunding(table);
      return provider;
    },
    configureLottery(
      finance: FinanceController | null,
      roomTypes: readonly number[] = hundredLotteryTypes,
      runtime?: AuthorityRuntime,
    ): void {
      if (runtime?.config?.finance?.banker_net === true)
        for (const type of bankerNetRoomTypes) state.bankerNetTypes!.add(type);
      for (const type of runtime?.config?.finance?.banker_net_room_types || []) {
        if (!bankerNetRoomTypes.includes(Number(type)))
          throw new Error("Lottery banker-net rollout contains an unsupported room type");
        state.bankerNetTypes!.add(Number(type));
      }
      if (state.finance && finance === null)
        throw new Error("Cannot remove active Lottery integration");
      if (
        !Array.isArray(roomTypes as unknown) ||
        roomTypes.some(
          (type) => !authorizedSeatFundingMode(type) && !hundredLotteryTypes.includes(type),
        )
      )
        throw new Error("Lottery rollout contains an unsupported room type");
      if (
        state.finance &&
        JSON.stringify([...state.financeTypes!].sort()) !==
          JSON.stringify([...new Set(roomTypes)].sort())
      )
        throw new Error("Cannot switch financial providers on active room types");
      if (!state.finance && runtime) {
        for (const table of runtime.registry!.tables.values())
          if (roomTypes.includes(Number(table.roomType))) {
            if (
              (table.hundredSettledInning !== table.inning &&
                [...(table.playerBets?.values() || [])].some((bets) => bets.length)) ||
              table.hundredBankers?.entries?.some((entry) => entry.onBanker) ||
              table.casinoBankers?.entries?.some((entry) => entry.onBanker) ||
              (table.kind === "normal" && table.hand) ||
              table.hundredBankers?.refunds?.length ||
              table.casinoBankers?.refunds?.length ||
              table.casinoBankers?.entries?.some((entry) => entry.dirty) ||
              table.casinoWalletDirty?.size ||
              table.casinoWalletTask ||
              (authorizedSeatFunding(table) === "wallet" &&
                table.members!.some((m) => !m.bot && m.point! > 0))
            )
              throw new Error(
                "Finish existing cash-funded rounds and banker escrows before switching to Lottery",
              );
          }
      }
      state.finance = finance;
      state.financeTypes = new Set(roomTypes);
      for (const member of state.members) {
        const b = member[memberKey];
        if (b) {
          bind(b.session, member, b.table, b.token);
          installSeatFinance(b.table);
        }
      }
    },
    settleLottery(
      table: AuthorityTable,
      round: AuthorityRound,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
    ): void {
      requireTransaction();
      const t = tx()!,
        controller = state.finance;
      if (!controller) throw new Error("Lottery controller is unavailable");
      t.financeSettlement = true;
      for (const item of results) {
        view(item.session);
        markAccount(t, item.session);
      }
      queueFinance(
        () => controller.settle(table, round, withFinalReports(table, results), outcome),
        undefined,
        { operation: "settle", table, round },
      );
    },
    stageFinalReports(table: AuthorityTable, reports: readonly CashReport[]): boolean {
      const t = tx();
      if (!t || !this.lotteryFor(table) || !t.financeSettlement) return false;
      t.finalReports ||= new Map();
      const records = t.finalReports.get(table) || new Map();
      for (const record of reports) {
        if (Number(record.agentId) !== Number(table.agentId) || record.replayOnly) continue;
        const snapshot: CashReport = JSON.parse(JSON.stringify(record));
        if (Buffer.byteLength(JSON.stringify(snapshot)) > 256000)
          throw Object.assign(new Error("Final display report exceeds settlement storage limit"), {
            status: 413,
          });
        records.set(Number(record.userId), snapshot);
      }
      t.finalReports.set(table, records);
      return true;
    },
    registerBanker(
      table: AuthorityTable,
      round: AuthorityRound,
      session: WalletSession,
      member: AuthorityMember | undefined,
      cap: unknown,
    ): void {
      requireTransaction();
      validMoney(cap);
      const { carry } = bankerLease(table, session, member);
      markAccount(tx()!, session);
      if (cap > carry.amount) throw fail("Banker collateral is not funded");
      round.bankerAccounts ||= new Map();
      if (round.bankerAccounts.has(session.userId!)) return;
      const binding = { token: carry.token, tableKey: carry.tableKey, revision: carry.revision };
      round.bankerAccounts.set(session.userId!, { cap });
      queueFinance(
        () =>
          financeController().bet(
            table,
            round,
            session,
            [{ areaId: "banker:" + cap, amount: 0 }],
            {},
            binding,
          ),
        { table, round },
        { operation: "bankerBet", table, round },
      );
    },
    bankerResult(table: AuthorityTable, item: BankerTransfer, apply: boolean): BankerFinanceResult {
      const { session, score, member, cap } = item,
        { carry, value } = bankerLease(table, session, member);
      validMoney(Math.abs(score));
      if (
        Math.abs(score) > cap ||
        carry.amount + score < 0 ||
        value.balance + score < 0 ||
        !Number.isSafeInteger(value.balance + score) ||
        !Number.isSafeInteger(carry.amount + score)
      )
        throw fail("Banker result exceeds funded liability");
      const binding = { token: carry.token, tableKey: carry.tableKey, revision: carry.revision };
      if (apply) {
        markAccount(tx()!, session);
        value.balance += score;
        carry.amount += score;
        carry.revision++;
      }
      return {
        session,
        netScore: score,
        payout: Math.abs(score) + score,
        carry: binding,
        record: {
          roomId: table.roomId,
          inning: table.inning ?? table.currentInning,
          banker: true,
          score,
          cap,
        },
      };
    },
    reserveLottery(
      table: AuthorityTable,
      round: AuthorityRound,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
    ): void {
      requireTransaction();
      const t = tx()!;
      for (const item of results) {
        view(item.session);
        markAccount(t, item.session);
      }
      queueFinance(() => financeController().reserve(table, round, results, outcome), undefined, {
        operation: "reserve",
        table,
        round,
      });
    },
    /**
     * Await PrePay before SHOWDOWN.
     * Pool-control path: any failure means not reserved → force PLAYER_LOSE.
     * Do not treat lost-ack as success, and do not retry the same PrePay ID
     * (adoptIfUncertain=false implies retryUncertain=false).
     */
    awaitReserveLottery(
      table: AuthorityTable,
      round: AuthorityRound,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
      options: { timeoutSeconds?: number } = {},
    ): Promise<void> {
      requireTransaction();
      const t = tx()!;
      for (const item of results) {
        view(item.session);
        markAccount(t, item.session);
      }
      return financeController().reserve(table, round, results, outcome, {
        adoptIfUncertain: false,
        retryUncertain: false,
        timeoutSeconds: options.timeoutSeconds,
      });
    },
    /**
     * VOID_REFUND a finance round (e.g. mahjong 可胡 child offer after 过胡).
     * Releases the reservation without treating it as a paid settle.
     */
    voidLottery(
      table: AuthorityTable,
      round: AuthorityRound,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
    ): void {
      requireTransaction();
      const t = tx()!;
      for (const item of results) {
        view(item.session);
        markAccount(t, item.session);
      }
      t.financeSettlement = true;
      queueFinance(
        () =>
          financeController().settle(
            table,
            round,
            withFinalReports(table, results),
            outcome,
            { mode: "VOID_REFUND" },
          ),
        undefined,
        { operation: "void", table, round },
      );
    },
    awaitVoidLottery(
      table: AuthorityTable,
      round: AuthorityRound,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
    ): Promise<FinanceSettlementResult | void> {
      requireTransaction();
      const t = tx()!;
      for (const item of results) {
        view(item.session);
        markAccount(t, item.session);
      }
      t.financeSettlement = true;
      return financeController().settle(table, round, withFinalReports(table, results), outcome, {
        mode: "VOID_REFUND",
      });
    },
    renewLottery(table: AuthorityTable): void {
      const controller = this.lotteryFor(table);
      if (!controller) return;
      const rounds: object[] = [];
      if (table.lotteryRound) rounds.push(table.lotteryRound);
      // Live seat hand: renew if RESERVED (no-op otherwise). Covers seat PrePay
      // still open mid-hand without changing non-reserved games.
      if (table.hand && table.hand !== table.lotteryRound) rounds.push(table.hand);
      // Mahjong 可胡/已确认胡 child PrePays (independent rounds). Field names
      // are mahjong-only; other games simply omit them.
      const handExtras = table.hand as
        | (AuthorityRound & {
            mahjongHuOffer?: { round?: object } | null;
            mahjongHuOffersActive?: { round?: object }[];
          })
        | null
        | undefined;
      if (handExtras?.mahjongHuOffer?.round) rounds.push(handExtras.mahjongHuOffer.round);
      for (const offer of handExtras?.mahjongHuOffersActive || []) {
        if (offer?.round) rounds.push(offer.round);
      }
      // Dedupe by identity (same object twice is harmless but wasteful).
      const unique: object[] = [];
      const seen = new Set<object>();
      for (const round of rounds) {
        if (seen.has(round)) continue;
        seen.add(round);
        unique.push(round);
      }
      if (!unique.length) return;
      requireTransaction();
      const t = tx()!;
      for (const [uid, bets] of table.playerBets || []) {
        const session = table.playerSessions?.get(uid);
        if (session && !session.bot && bets.length) {
          view(session);
          markAccount(t, session);
        }
      }
      if (table.hand?.lotterySeatBooks) {
        for (const book of table.hand.lotterySeatBooks.values()) {
          if (book.session && !book.session.bot) {
            view(book.session);
            markAccount(t, book.session);
          }
        }
      }
      for (const round of unique) {
        queueFinance(() => controller.renew(table, round), undefined, {
          operation: "renew",
          table,
          round,
        });
      }
    },
    settlementPending(): boolean {
      return tx()?.financeSettlement === true;
    },
    managed(): boolean {
      return Boolean(tx());
    },
    async prepareEntry(session: WalletSession, room?: object): Promise<void> {
      const current = tx();
      if (!current?.entryOnly) return;
      const accounts = new Map<string, WalletSession>();
      const include = (s: WalletSession) => {
        if (!s.bot && s.userId && s.agentId && !current.loadedAccounts.has(identity(s)))
          accounts.set(identity(s), s);
      };
      include(session);
      if (room) {
        for (const s of retainedSessions(room as AuthorityTable, true)) include(s);
      }
      await Promise.all([...accounts.values()].map(read));
    },
    run<T>(
      action: () => T | PromiseLike<T>, runtime: AuthorityRuntime, scope?: "entry",
    ): Promise<T> {
      if (tx()) return Promise.resolve().then(action);
      const task = state.tail.catch(() => {}).then(() => execute(action, runtime, scope === "entry"));
      state.tail = task;
      return task;
    },
    deliver(send: () => unknown): void {
      const t = tx();
      if (t) t.deliveries.push(send);
      else send();
    },
    async load(session: WalletSession) {
      const key = identity(session);
      await read(session);
      if (identity(session) !== key) throw fail("资金查询账户已变化，请重新加载钱包");
      attach(session);
      return session;
    },
    async refreshCarry(session: WalletSession) {
      const current = tx();
      const key = identity(session);
      // Hall queries carry before the player has a session on this instance.
      if (!current || (!current.loadedAccounts.has(key) && !current.accounts.has(key))) {
        await read(session);
        current?.loadedAccounts.add(key);
      }
      return this.carryRecord(session);
    },
    carryRecord(session: WalletSession) {
      const value = view(session);
      return value.carry ? { ...value.carry, expiresAt: value.expiresAt } : null;
    },
    available(session: WalletSession) {
      const a = view(session);
      return a.balance - (a.carry?.amount || 0);
    },
    assertCashEntry(session: WalletSession, table: AuthorityTable) {
      const c = view(session).carry;
      if (c && c.tableKey !== tableKey(table)) throw fail("当前仍有其他棋牌桌带入，请先离座");
      return c;
    },
    async checkCashEntry(session: WalletSession, table: AuthorityTable) {
      if (!tx()) await read(session);
      return this.assertCashEntry(session, table);
    },
    reserveCarry(
      session: WalletSession,
      member: BoundMember,
      table: AuthorityTable,
      amount: unknown,
    ): WalletResult {
      requireTransaction();
      validMoney(amount);
      this.lotteryFor(table);
      const value = view(session);
      this.assertCashEntry(session, table);
      const old = member[memberKey];
      const carry = value.carry;
      if (carry) {
        if (carry.tableKey !== tableKey(table)) throw fail("已有带入，请恢复原座位");
        if (old && old.token !== carry.token) throw fail("已有带入，请恢复原座位");
        if (!old) {
          const existing = [...state.members].find(
            (candidate) =>
              candidate !== member &&
              candidate[memberKey]?.table === table &&
              identity(candidate[memberKey]!.session) === identity(session) &&
              !candidate[memberKey]!.released,
          );
          if (existing) throw fail("已有带入，请恢复原座位");
          bind(session, member, table, carry.token);
        }
      }
      if (amount > this.available(session)) return { ok: false, balance: value.balance };
      const token = carry?.token || randomUUID();
      stage(session, "reserve", amount, { fields: { token, tableKey: tableKey(table) } });
      const nextCarry = carry || { token, tableKey: tableKey(table), amount: 0, revision: 0 };
      value.carry = nextCarry;
      nextCarry.amount += amount;
      nextCarry.revision++;
      value.expiresAt = Date.now() + TTL;
      const shadow = member[memberKey]?.netHand?.lotterySeatBooks?.get(Number(member.uid));
      if (shadow?.netActive) {
        shadow.opening += amount;
        shadow.point += amount;
      }
      if (!old || old.released) bind(session, member, table, token);
      installSeatFinance(table);
      return { ok: true, balance: value.balance, carry: value.carry.amount };
    },
    transferCarry(
      session: WalletSession, from: AuthorityTable, member: BoundMember,
      to: AuthorityTable, next: BoundMember,
    ): void {
      const t = requireTransaction();
      const { binding, carry, value } = fundedLease(member);
      const book = from.hand?.lotterySeatBooks?.get(Number(member.uid));
      if (t.steps.length || t.financeActions.length || binding.table !== from ||
          binding.session !== session || binding.pendingDeparture || carry.tableKey !== tableKey(from) ||
          !carry.amount || member.point !== carry.amount || next.point !== carry.amount ||
          next.uid !== member.uid || next[memberKey] || tableKey(from) === tableKey(to) ||
          from.roomType !== to.roomType || from.playMode !== to.playMode || to.hand ||
          (from.hand && (!member.folded ||
            ![19, 25].includes(Number(from.roomType)) ||
            (seatLotteryFunding(from) && !book))) ||
          (book && (book.member !== member || book.netActive || book.payout || book.creditCarry)))
        throw fail("Seat cannot change tables");
      this.lotteryFor(to);
      const original = fields(binding, carry);
      const token = randomUUID(), target = tableKey(to);
      // One revision-checked cashApply. Never expose a released seat or attach
      // a new one on a failed submission, or mix these steps with Lottery.
      stage(session, "release", carry.amount, { fields: original });
      stage(session, "reserve", carry.amount, { fields: { token, tableKey: target } });
      value.carry = { token, tableKey: target, amount: carry.amount, revision: 1 };
      value.expiresAt = Date.now() + TTL;
      this.deliver(() => {
        if (book) book.foldedCarry = original;
        binding.released = true;
        state.members.delete(member);
        bind(session, next, to, token);
        installSeatFinance(to);
      });
    },
    releaseCarry(
      session: WalletSession,
      member: BoundMember | undefined,
      amount: unknown = member?.point || 0,
      keepOwner = false,
    ): boolean {
      if (!member) return false;
      const l = lease(member, false);
      if (!l) {
        const binding = member?.[memberKey];
        if (binding) {
          binding.released = true;
          state.members.delete(member);
        }
        return Boolean(binding);
      }
      validMoney(amount);
      if (amount > l.carry.amount) throw fail("带出超过带入值");
      stage(l.binding.session, "release", amount, {
        fields: { ...fields(l.binding, l.carry), keepOwner },
      });
      l.carry.amount -= amount;
      l.carry.revision++;
      l.value.expiresAt = Date.now() + TTL;
      if (!l.carry.amount && !keepOwner) {
        l.value.carry = null;
        l.binding.released = true;
        state.members.delete(member);
      }
      if (keepOwner) l.binding.pendingDeparture = true;
      return true;
    },
    renewCarry(member: BoundMember): void {
      const l = lease(member);
      if (!l) return;
      if (l.value.expiresAt - Date.now() > TTL - RENEW) return;
      stage(l.binding.session, "renew", 0, { fields: fields(l.binding, l.carry) });
      l.value.expiresAt = Date.now() + TTL;
    },
    guardCashTable(table: AuthorityTable) {
      this.renewLottery(table);
      const members = new Set<BoundMember>([
        ...(table.members || []),
        ...(table.hand?.participants || []),
        ...(table.hand?.statsPlayers || []).map((p) => p.member || p),
      ]);
      for (const bankers of [table.hundredBankers, table.casinoBankers]) {
        for (const entry of bankers?.entries || []) {
          // A missing lease cannot be renewed. Leave the normal down-bank path
          // available, and require a valid lease before registering a wager.
          if (entry.onBanker && entry.collateralMember && lease(entry.collateralMember, false))
            members.add(entry.collateralMember);
        }
      }
      for (const m of members) if (m[memberKey]) this.renewCarry(m);
    },
    releaseFinishedCarries(table: AuthorityTable) {
      if (table.hand || table.phase === "playing") return;
      for (const member of [...state.members]) {
        const b = member[memberKey];
        if (b?.table === table && b.pendingDeparture) this.releaseCarry(b.session, member);
      }
    },
    debit(session: WalletSession, amount: unknown, meta?: AuthorityMetadata): WalletBalanceResult {
      requireTransaction();
      validMoney(amount);
      const v = view(session);
      if (amount > this.available(session)) return { ok: false, balance: v.balance };
      if (state.finance && meta?.finance?.kind === "bet") {
        const t = tx()!,
          { table, round, bets } = meta.finance;
        if (bets!.reduce((sum, b) => sum + b.amount, 0) !== amount)
          throw new Error("Financial wager amount mismatch");
        markAccount(t, session);
        const operation = {};
        queueFinance(
          () => financeController().bet(table, round, session, bets!, operation),
          meta.finance,
          { operation: "bet", table, round },
        );
      } else stage(session, "debit", amount, { meta, financeTable: meta?.table });
      v.balance -= amount;
      return { ok: true, balance: v.balance };
    },
    credit(session: WalletSession, amount: unknown, meta?: AuthorityMetadata): WalletBalanceResult {
      requireTransaction();
      validMoney(amount);
      const v = view(session);
      if (!Number.isSafeInteger(v.balance + amount)) throw new Error("Invalid wallet balance");
      if (state.finance && meta?.finance) {
        const t = tx()!,
          { kind, table, round } = meta.finance;
        markAccount(t, session);
        if (kind === "cancel") {
          const operation = {};
          queueFinance(
            async () => {
              const receipt = await financeController().cancel(table, round, session, operation);
              if (receipt.refund !== amount)
                throw Object.assign(new Error("Financial cancellation refund mismatch"), {
                  status: 503,
                });
              return receipt;
            },
            undefined,
            { operation: "cancel", table, round },
          );
        } else if (kind === "payout") t.financeCredits = true;
        else throw new Error("Unknown financial credit");
      } else stage(session, "credit", amount, { meta, financeTable: meta?.table });
      v.balance += amount;
      return { ok: true, balance: v.balance };
    },
    async persist() {},
  };
  return wallet;
}
