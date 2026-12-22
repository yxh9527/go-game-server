import type {
  WalletSession,
  FinanceTable,
  FinanceAccount,
  FinanceCarry,
  FinanceBet,
  FinanceSettlementInput,
  FinanceNetInput,
  FinanceItem,
  FinanceMethod,
  FinanceRequest,
  FinanceResponse,
  FinanceRpc,
  PoolControlDecisionRequest,
  PoolControlDecisionResponse,
  RoundState,
  RoundCommand,
  RoundSettlement,
  RoundFinanceOptions,
  FinanceBetResult,
  FinanceCancelResult,
  FinanceSettlementResult,
} from "./types";
import { createHash, randomUUID } from "node:crypto";
import { bindRoundGameRoute } from "../../../shared/rpc/game-routes";
import { scoreToMoney, moneyToScore } from "./money-format";
import { authorizedSeatFundingMode } from "../core/seat/funding-policy";
export { scoreToMoney, moneyToScore };

/** Room types that forward SEAT_NET liability via LIABILITY_CAP at hand start. Empty: seat games use post-decision exact PrePay. */
export const SEAT_LIABILITY_CAP_ROOM_TYPES = new Set<number>();

/** Seat short-hand reserve/renew window: covers SSS arrange (90s) + extensions + buffer. */
export const SEAT_LIABILITY_CAP_TIMEOUT_SECONDS = 180;

/** Conservative max system net payout: sum of non-bot opening chips. */
export function estimateSeatLiabilityScore(
  players: readonly { bot?: boolean; openingPoint?: number; point?: number; member?: { bot?: boolean; point?: number } }[],
): number {
  let total = 0;
  for (const player of players) {
    const member = player.member || player;
    if (member.bot || player.bot) continue;
    const opening = Number(
      Number.isSafeInteger(player.openingPoint) ? player.openingPoint : member.point,
    );
    if (!Number.isSafeInteger(opening) || opening < 0)
      throw fail("Invalid seat opening liability", "FINANCE_AMOUNT_INVALID");
    total += opening;
    if (!Number.isSafeInteger(total)) throw fail("Seat liability overflow", "FINANCE_AMOUNT_INVALID");
  }
  return total;
}

const stateKey = Symbol.for("gogame.lottery.round-finance.v1");
const fail = (message: string, code = "FINANCE_REJECTED") =>
  Object.assign(new Error(message), { code, status: 503 });
const accountKey = (item: FinanceAccount): string => Number(item.userId) + ":" + item.currencyType;
function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw fail("Nonfinite game result");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(record)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(record[k]))
        .join(",") +
      "}"
    );
  }
  throw fail("Game result must contain JSON values");
}
const hash = (value: unknown): string =>
  createHash("sha256").update(canonical(value)).digest("hex");
/** NORMAL/BANKER_NET: every item.payout is money zero ("0" / "0.00"). */
function isZeroPayoutItems(items: readonly FinanceItem[]): boolean {
  if (!items.length) return false;
  for (const item of items) {
    try {
      if (moneyToScore(item.payout) !== 0) return false;
    } catch {
      return false;
    }
  }
  return true;
}
/** Parse signed wire money ("-1.00") to integer score; invalid → throw. */
function signedMoneyToScore(value: string): number {
  if (typeof value !== "string" || !/^-?\d+(\.\d{1,2})?$/.test(value))
    throw fail("Invalid financial balance");
  if (value.startsWith("-")) return -moneyToScore(value.slice(1));
  return moneyToScore(value);
}
/**
 * Align with B seatNetNeedsPositivePoolFunding: positive CNY totalNet needs pool.
 * Same-currency sum only (no exchange table on A); mixed/invalid → needs pool.
 */
function seatNetNeedsPositivePoolFunding(items: readonly FinanceItem[]): boolean {
  if (!items.length) return true;
  let total = 0;
  let currency: string | undefined;
  for (const item of items) {
    if (!item.netScore) return true;
    if (currency === undefined) currency = item.currencyType;
    else if (currency !== item.currencyType) return true;
    try {
      total += signedMoneyToScore(item.netScore);
    } catch {
      return true;
    }
    if (!Number.isSafeInteger(total)) return true;
  }
  return total > 0;
}
function errorFields(error: unknown): { uncertain?: unknown; code?: unknown; status?: unknown } {
  return error !== null && (typeof error === "object" || typeof error === "function") ? error : {};
}
const isUncertain = (error: unknown): boolean => {
  const e = errorFields(error);
  return (
    Boolean(e.uncertain) ||
    [1, 2, 4, 13, 14].includes(Number(e.code)) ||
    [502, 503, 504].some((status) => status === e.status)
  );
};
const errorCode = (error: unknown): string | number => {
  const code = errorFields(error).code;
  return typeof code === "number" || typeof code === "string" ? code : "";
};

export function createRoundFinance(
  common: FinanceRpc,
  { routes, clock = Date.now }: RoundFinanceOptions = {},
) {
  const owner = ((common as FinanceRpc & { [stateKey]?: { rounds: WeakMap<object, RoundState> } })[
    stateKey
  ] ||= { rounds: new WeakMap<object, RoundState>() });
  function state(table: FinanceTable, round: object): RoundState {
    let current = owner.rounds.get(round);
    if (!current) {
      const route = bindRoundGameRoute(round, routes, table.cfg);
      if (!route) throw fail("Financial game mapping required");
      const rawLevel = table.cfg?.finance_level,
        level = Number(rawLevel);
      if (rawLevel == null || rawLevel === "")
        throw fail("Explicit financial pool level required", "FINANCE_LEVEL_MISSING");
      if (!Number.isInteger(level) || level < 0 || level > 0xffffffff)
        throw fail("Explicit financial pool level required", "FINANCE_LEVEL_MISSING");
      current = {
        route,
        roundId: "gg-" + randomUUID(),
        agent: Number(table.agentId),
        level,
        revision: 0,
        digest: "",
        sequence: 0,
        phase: "BETTING",
        accounts: new Map(),
        commands: new WeakMap(),
        tail: Promise.resolve(),
        reservation: null,
        settlement: null,
      };
      if (!Number.isInteger(current.agent) || current.agent < 0 || current.agent > 0xffffffff)
        throw fail("Invalid trusted agent");
      owner.rounds.set(round, current);
    }
    return current;
  }
  const routeOf = (s: RoundState) => ({
    roundId: s.roundId,
    agent: s.agent,
    gameId: s.route.number,
    level: s.level,
  });
  async function invoke(
    s: RoundState,
    method: FinanceMethod,
    request: FinanceRequest,
    options: { retryUncertain?: boolean } = {},
  ): Promise<FinanceResponse> {
    const retryUncertain = options.retryUncertain !== false;
    s.lastOperation = {
      method,
      requestId:
        request.requestId || request.settlementId || request.betId || request.reservationId || "",
      roundId: s.roundId,
      at: clock(),
      state: "pending",
      attempts: 1,
    };
    try {
      const response = await common.finance(method, request, s.agent);
      s.lastOperation.state = "responded";
      return response;
    } catch (error) {
      s.lastOperation = {
        ...s.lastOperation,
        state: "failed",
        code: errorCode(error),
        uncertain: Boolean(isUncertain(error)),
      };
      if (!isUncertain(error)) throw error;
      // Open-reveal PrePay: timeout/uncertain = fail = force PLAYER_LOSE.
      // Do not re-send the same requestId (would keep the original win outcome).
      if (!retryUncertain) throw error;
      // Query before an identical retry. Never invent a second bet/settlement
      // ID after a timeout. The backend owns persistence and deduplication.
      let snapshot;
      try {
        snapshot = await common.finance("getRoundFinanceState", { roundId: s.roundId }, s.agent);
      } catch (queryError) {
        s.lastOperation.state = "confirmation-failed";
        throw Object.assign(
          fail("Financial outcome could not be confirmed", "FINANCE_CONFIRMATION_REQUIRED"),
          { cause: queryError, uncertain: true },
        );
      }
      s.lastOperation.authoritativeState = snapshot?.state || "";
      if (!snapshot || ![0, 10].includes(snapshot.code))
        throw Object.assign(fail("Financial state query failed", "FINANCE_CONFIRMATION_REQUIRED"), {
          uncertain: true,
        });
      if (method === "renewReservation" && snapshot.code === 0 && snapshot.state === "EXPIRED")
        throw fail("Reservation expired", "FINANCE_RESERVATION_EXPIRED");
      // Immutable request is retried once only after the authoritative query.
      // Even a completed settlement is retried with its original ID to obtain
      // original item results, rather than infer balances from a later read.
      s.lastOperation.attempts = 2;
      try {
        const response = await common.finance(method, request, s.agent);
        s.lastOperation.state = "responded-after-confirmation";
        return response;
      } catch (retryError) {
        s.lastOperation.state = "confirmation-required";
        s.lastOperation.code = errorCode(retryError);
        throw Object.assign(
          fail("Financial outcome requires confirmation", "FINANCE_CONFIRMATION_REQUIRED"),
          { cause: retryError, uncertain: true },
        );
      }
    }
  }
  function check(response: FinanceResponse): FinanceResponse {
    if (!response || response.code !== 0)
      throw fail(response?.reason || "Financial business request rejected");
    return response;
  }
  function enqueue<T>(s: RoundState, work: () => T | PromiseLike<T>): Promise<T> {
    const task = s.tail.catch(() => {}).then(work);
    s.tail = task;
    return task;
  }
  function validPlayer(s: RoundState, session: WalletSession): FinanceAccount {
    if (
      session?.bot ||
      Number(session?.agentId) !== s.agent ||
      !Number.isInteger(Number(session.userId)) ||
      Number(session.userId) <= 0 ||
      Number(session.userId) > 0xffffffff ||
      typeof session.currency !== "string" ||
      !session.currency
    )
      throw fail("Financial account identity mismatch");
    return { userId: Number(session.userId), currencyType: session.currency };
  }
  function validateHeader(s: RoundState, response: FinanceResponse): void {
    if (response.roundId !== s.roundId)
      throw fail("Financial round response mismatch", "FINANCE_RESPONSE_INVALID");
  }
  function settlementItems(
    s: RoundState,
    results: readonly FinanceSettlementInput[],
    outcome: unknown,
  ): FinanceItem[] {
    const items = results
      .map((item) => {
        const account = validPlayer(s, item.session),
          active = s.accounts.get(accountKey(account));
        if (!active) throw fail("Settlement contains an account without accepted wagers");
        if (item.netScore !== undefined) {
          if (
            ![31, 58, 59].includes(Number(s.route.roomType)) ||
            active.amount !== 0 ||
            !item.carry ||
            !Number.isSafeInteger(item.netScore)
          )
            throw fail("Invalid funded banker result");
          const effective = Math.abs(item.netScore);
          return {
            ...account,
            betAmount: scoreToMoney(effective),
            payout: scoreToMoney(effective + item.netScore),
            profit: scoreToMoney(item.netScore, true),
            netScore: scoreToMoney(item.netScore, true),
            pump: "0.00",
            carry: { ...item.carry },
            record: canonical(item.record ?? outcome),
          };
        }
        return {
          ...account,
          betAmount: scoreToMoney(active.amount),
          payout: scoreToMoney(item.payout),
          profit: scoreToMoney(item.payout - active.amount, true),
          pump: scoreToMoney(item.pump || 0),
          record: canonical(item.record ?? outcome),
          ...(item.carry ? { carry: { ...item.carry } } : {}),
        };
      })
      .sort((a, b) => a.userId - b.userId || a.currencyType.localeCompare(b.currencyType));
    if (new Set(items.map(accountKey)).size !== items.length || items.length !== s.accounts.size)
      throw fail("Settlement must cover every active account exactly once");
    return items;
  }
  function adoptReservation(
    s: RoundState,
    outcomeHash: string,
    signature: string,
    reservationMode: string,
    reserved: {
      reservationId?: string;
      expiresAt?: string | number;
      outcomeHash?: string;
      betDigest?: string;
      state?: string;
      success?: boolean;
    },
  ): boolean {
    if (
      reserved.state !== "RESERVED" ||
      !reserved.reservationId ||
      reserved.outcomeHash !== outcomeHash ||
      Number(reserved.expiresAt) <= Math.floor(clock() / 1000)
    )
      return false;
    if (reserved.betDigest != null && reserved.betDigest !== "" && reserved.betDigest !== s.digest)
      return false;
    s.reservation = {
      id: reserved.reservationId,
      expiresAt: Number(reserved.expiresAt),
      outcomeHash,
      signature,
      ...(reservationMode ? { mode: reservationMode } : {}),
    };
    s.phase = "RESERVED";
    return true;
  }

  async function adoptReservationFromState(
    s: RoundState,
    outcomeHash: string,
    signature: string,
    reservationMode: string,
  ): Promise<boolean> {
    let snapshot: FinanceResponse;
    try {
      snapshot = await common.finance("getRoundFinanceState", { roundId: s.roundId }, s.agent);
    } catch {
      return false;
    }
    if (!snapshot || snapshot.code !== 0) return false;
    return adoptReservation(s, outcomeHash, signature, reservationMode, {
      state: snapshot.state,
      reservationId: snapshot.reservationId,
      expiresAt: snapshot.expiresAt,
      outcomeHash: snapshot.outcomeHash,
      betDigest: snapshot.betDigest,
      success: true,
    });
  }

  async function reserveNow(
    s: RoundState,
    items: readonly FinanceItem[],
    outcomeHash: string,
    reservationMode = "",
    adoptIfUncertain = true,
    retryUncertain = adoptIfUncertain,
    timeoutSeconds?: number,
  ): Promise<void> {
    // A display report is captured only when the actual hand settles. It may
    // be attached after card revelation; the original game result and all
    // economic fields must still agree with the earlier reservation.
    const reservedItems = items.map((item) => {
      let source: unknown;
      try {
        source = JSON.parse(item.record);
      } catch {
        return item;
      }
      if (
        !source ||
        typeof source !== "object" ||
        Array.isArray(source) ||
        !Object.hasOwn(source, "completedDisplayReport")
      )
        return item;
      const { completedDisplayReport, ...record } = source as Record<string, unknown>;
      return { ...item, record: canonical(record) };
    });
    const signature = hash({ items: reservedItems, outcomeHash, reservationMode });
    if (s.reservation) {
      // LIABILITY_CAP locks a payout ceiling, not a final outcomeHash.
      // Exact reserves still reject distinct economic outcomes.
      if (
        s.reservation.mode !== "LIABILITY_CAP" &&
        s.reservation.outcomeHash !== outcomeHash
      )
        throw fail("Reserved game outcome changed");
      if (s.reservation.expiresAt <= Math.floor(clock() / 1000))
        throw fail("Reservation expired", "FINANCE_RESERVATION_EXPIRED");
      return;
    }
    if (!items.length) return;
    // Product: never send replaceReservationId. Stale remote reserves expire on B;
    // a conflicting PrePay is a hard failure (open-reveal already force-lost).
    const defaultTimeout =
      reservationMode === "LIABILITY_CAP" ? SEAT_LIABILITY_CAP_TIMEOUT_SECONDS : 60;
    const request = {
      ...routeOf(s),
      requestId: randomUUID(),
      betDigest: s.digest,
      outcomeHash,
      timeoutSeconds:
        typeof timeoutSeconds === "number" &&
        Number.isSafeInteger(timeoutSeconds) &&
        timeoutSeconds > 0
          ? timeoutSeconds
          : defaultTimeout,
      ...(reservationMode ? { reservationMode } : {}),
      items: items.map(({ userId, currencyType, payout, netScore }) => ({
        userId,
        currencyType,
        payout: netScore !== undefined ? (netScore.startsWith("-") ? "0.00" : netScore) : payout,
      })),
    };
    try {
      const reserved = check(await invoke(s, "prePay", request, { retryUncertain }));
      validateHeader(s, reserved);
      if (
        reserved.success !== true ||
        !adoptReservation(s, outcomeHash, signature, reservationMode, reserved)
      )
        throw fail("Reservation response mismatch", "FINANCE_RESPONSE_INVALID");
    } catch (error) {
      // Seat LIABILITY_CAP / non-reveal reserves may recover a lost ack.
      // Open-reveal pool control passes adoptIfUncertain=false: any failure
      // means "not reserved" → caller forces PLAYER_LOSE.
      if (adoptIfUncertain) {
        const code = errorCode(error);
        if (
          isUncertain(error) ||
          code === "FINANCE_CONFIRMATION_REQUIRED" ||
          /ROUND_CONFLICT/i.test(String((error as { message?: string })?.message || ""))
        ) {
          if (await adoptReservationFromState(s, outcomeHash, signature, reservationMode)) return;
        }
      }
      throw error;
    }
  }
  return Object.freeze({
    identity(table: FinanceTable, round: object) {
      const s = state(table, round);
      return Object.freeze({ ...routeOf(s), symbol: s.route.symbol });
    },
    reserve(
      table: FinanceTable,
      round: object,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
      options: {
        adoptIfUncertain?: boolean;
        retryUncertain?: boolean;
        /** Short-lived offer locks (e.g. mahjong 可胡 window). */
        timeoutSeconds?: number;
      } = {},
    ): Promise<void> {
      const s = state(table, round),
        items = settlementItems(s, results, outcome),
        outcomeHash = hash(outcome);
      const adoptIfUncertain = options.adoptIfUncertain !== false;
      // Open-reveal: adoptIfUncertain=false also disables same-ID PrePay retry.
      const retryUncertain =
        options.retryUncertain !== undefined ? options.retryUncertain : adoptIfUncertain;
      return enqueue(s, () =>
        reserveNow(
          s,
          items,
          outcomeHash,
          undefined,
          adoptIfUncertain,
          retryUncertain,
          options.timeoutSeconds,
        ),
      );
    },
    reserveLiabilityCap(
      table: FinanceTable,
      round: object,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
    ): Promise<{ reservationId: string }> {
      const s = state(table, round);
      if (!SEAT_LIABILITY_CAP_ROOM_TYPES.has(Number(s.route.roomType)))
        throw fail("Liability cap reservation is not available for this game");
      const items = settlementItems(s, results, outcome),
        outcomeHash = hash(outcome);
      return enqueue(s, async () => {
        await reserveNow(s, items, outcomeHash, "LIABILITY_CAP");
        if (!s.reservation?.id) throw fail("Liability cap reservation missing", "FINANCE_RESPONSE_INVALID");
        return { reservationId: s.reservation.id };
      });
    },
    settleNet(
      table: FinanceTable,
      round: object,
      results: readonly FinanceNetInput[],
      outcome: unknown,
    ): Promise<FinanceSettlementResult> {
      const s = state(table, round);
      if (authorizedSeatFundingMode(Number(s.route.roomType)) !== "carry-net")
        throw fail("Net settlement is not available for this game");
      const items = results
        .map((result) => {
          const account = validPlayer(s, result.session),
            registered = s.accounts.get(accountKey(account));
          if (!registered || registered.amount !== 0 || !result.carry)
            throw fail("Net settlement requires a registered carry account");
          const effective = Math.abs(result.score);
          return {
            ...account,
            betAmount: scoreToMoney(effective),
            payout: scoreToMoney(effective + result.score),
            profit: scoreToMoney(result.score, true),
            netScore: scoreToMoney(result.score, true),
            pump: scoreToMoney(result.pump || 0),
            carry: { ...result.carry },
            record: canonical(result.record ?? outcome),
          };
        })
        .sort((a, b) => a.userId - b.userId || a.currencyType.localeCompare(b.currencyType));
      if (items.length !== s.accounts.size || new Set(items.map(accountKey)).size !== items.length)
        throw fail("Net settlement must include every registered account");
      const outcomeHash = hash(outcome),
        signature = hash({ items, outcomeHash, mode: "SEAT_NET" });
      if (s.settlement) {
        if (s.settlement.signature !== signature) throw fail("Net settlement content changed");
        return s.settlement.task!;
      }
      const settlement: RoundSettlement = { id: randomUUID(), signature };
      s.settlement = settlement;
      settlement.task = enqueue(s, async () => {
        if (!items.length) {
          s.phase = "SETTLED";
          return { ok: true, balances: new Map<number, number>() };
        }
        // Exact PrePay: never REPLACE. totalNet>0 needs a matching reserve (or
        // fresh PrePay); conflict with a stale remote reserve is fatal.
        // totalNet≤0: settle without second PrePay; B defers old reserve expire.
        // LIABILITY_CAP: settle hash may differ; B enforces payout ≤ cap.
        let reservationId = s.reservation?.id || "";
        const localIsCap = s.reservation?.mode === "LIABILITY_CAP";
        const needsPool = seatNetNeedsPositivePoolFunding(items);
        if (needsPool && !localIsCap) {
          if (
            s.reservation?.outcomeHash &&
            s.reservation.outcomeHash !== outcomeHash
          )
            throw fail("Reserved game outcome changed");
          // Open-reveal already refused this economic outcome: never PrePay it again.
          const rejected = (round as { seatRejectedPrepayOutcome?: unknown }).seatRejectedPrepayOutcome;
          if (rejected != null && hash(rejected) === outcomeHash && !s.reservation)
            throw fail("Open-reveal PrePay already refused this outcome", "INSUFFICIENT_POOL");
          await reserveNow(s, items, outcomeHash, "", true, true);
          reservationId = s.reservation?.id || "";
        } else if (!localIsCap) {
          try {
            const snapshot = await common.finance(
              "getRoundFinanceState",
              { roundId: s.roundId },
              s.agent,
            );
            if (
              snapshot &&
              snapshot.code === 0 &&
              snapshot.state === "RESERVED" &&
              snapshot.reservationId
            ) {
              const remoteHash = snapshot.outcomeHash ? String(snapshot.outcomeHash) : "";
              const remoteIsCap = snapshot.reservationMode === "LIABILITY_CAP";
              // Adopt id for ≤0 path (hash may differ); never REPLACE.
              reservationId = reservationId || String(snapshot.reservationId);
              if (!s.reservation && reservationId) {
                s.reservation = {
                  id: reservationId,
                  expiresAt:
                    Number(snapshot.expiresAt) || Math.floor(clock() / 1000) + 60,
                  outcomeHash: remoteHash || outcomeHash,
                  signature,
                  ...(remoteIsCap ? { mode: "LIABILITY_CAP" } : {}),
                };
                s.phase = "RESERVED";
              }
            }
          } catch {
            // B may still adopt the unique RESERVED row by roundId when hashes match.
          }
        }
        const response = check(
          await invoke(s, "settlement", {
            ...routeOf(s),
            settlementId: settlement.id,
            betDigest: s.digest,
            reservationId,
            mode: "SEAT_NET",
            outcomeHash,
            items,
          }),
        );
        validateHeader(s, response);
        if (
          response.state !== "SETTLED" ||
          response.settlementId !== settlement.id ||
          !Array.isArray(response.items) ||
          response.items.length !== items.length
        )
          throw fail("Net settlement response mismatch", "FINANCE_RESPONSE_INVALID");
        const balances = new Map<number, number>();
        for (const item of response.items) {
          if (
            item.code !== 0 ||
            balances.has(item.userId) ||
            !items.some((expected) => expected.userId === item.userId)
          )
            throw fail("Net settlement account mismatch", "FINANCE_RESPONSE_INVALID");
          balances.set(item.userId, moneyToScore(item.currency));
        }
        s.phase = "SETTLED";
        return { ok: true, balances };
      });
      return settlement.task;
    },
    bet(
      table: FinanceTable,
      round: object,
      session: WalletSession,
      bets: readonly FinanceBet[],
      operation: object = {},
      carry?: FinanceCarry,
    ): Promise<FinanceBetResult> {
      const s = state(table, round),
        account = validPlayer(s, session);
      if (!Array.isArray(bets as unknown) || !bets.length) throw fail("Empty wager");
      const normalized = bets.map((b) => ({
        amount: scoreToMoney(b.amount),
        areaId: String(b.areaId ?? ""),
      }));
      const binding = carry
        ? { token: carry.token, tableKey: carry.tableKey, revision: carry.revision }
        : null;
      if (
        binding &&
        (bets.length !== 1 ||
          !binding.token ||
          !binding.tableKey ||
          !Number.isSafeInteger(binding.revision) ||
          binding.revision < 0)
      )
        throw fail("Invalid seat carry wager binding");
      const signature = hash({ account, bets: normalized, carry: binding }),
        previous = s.commands.get(operation);
      if (previous) {
        if (previous.signature !== signature) throw fail("Wager operation changed");
        return previous.task! as Promise<FinanceBetResult>;
      }
      const record: RoundCommand = { signature };
      s.commands.set(operation, record);
      record.task = enqueue(s, async () => {
        if (!["BETTING", "RESERVED"].includes(s.phase) || s.settlement)
          throw fail("Round no longer accepts wagers");
        const items = normalized.map((item) => ({
          ...account,
          ...item,
          betId: s.roundId + ":rev:" + s.revision + ":" + ++s.sequence,
          ...(binding ? { carry: binding } : {}),
        }));
        const request = { ...routeOf(s), requestId: randomUUID(), items };
        const response = check(await invoke(s, "bet", request));
        validateHeader(s, response);
        if (
          !Array.isArray(response.items) ||
          response.items.length !== items.length ||
          typeof response.betDigest !== "string" ||
          !response.betDigest
        )
          throw fail("Incomplete bet response", "FINANCE_RESPONSE_INVALID");
        let accepted = 0,
          total = 0,
          balance;
        for (let i = 0; i < items.length; i++) {
          const item = response.items[i];
          if (item.betId !== items[i].betId || item.userId !== account.userId)
            throw fail("Bet account response mismatch", "FINANCE_RESPONSE_INVALID");
          if (item.accepted && item.code === 0) {
            accepted++;
            total += moneyToScore(normalized[i].amount);
            balance = moneyToScore(item.currency);
          } else if (item.accepted || item.code === 0)
            throw fail("Inconsistent bet response", "FINANCE_RESPONSE_INVALID");
        }
        s.digest = response.betDigest;
        s.phase = response.state;
        if (accepted !== items.length) {
          if (accepted)
            throw Object.assign(
              fail(
                "Some wagers committed; round requires confirmation",
                "FINANCE_CONFIRMATION_REQUIRED",
              ),
              { uncertain: true },
            );
          return { ok: false };
        }
        if (!Number.isSafeInteger(total))
          throw fail("Wager total overflow", "FINANCE_RESPONSE_INVALID");
        const key = accountKey(account),
          prior = s.accounts.get(key);
        const amount = (prior?.amount || 0) + total;
        if (!Number.isSafeInteger(amount))
          throw fail("Round wager total overflow", "FINANCE_RESPONSE_INVALID");
        s.accounts.set(key, { ...account, amount });
        return { ok: true, balance, betDigest: s.digest };
      });
      return record.task as Promise<FinanceBetResult>;
    },
    cancel(
      table: FinanceTable,
      round: object,
      session: WalletSession,
      operation: object = {},
    ): Promise<FinanceCancelResult> {
      const s = state(table, round),
        account = validPlayer(s, session),
        prior = s.commands.get(operation),
        signature = hash(account);
      if (prior) {
        if (prior.signature !== signature) throw fail("Cancellation operation changed");
        return prior.task! as Promise<FinanceCancelResult>;
      }
      const record: RoundCommand = { signature };
      s.commands.set(operation, record);
      record.task = enqueue(s, async () => {
        if (s.phase !== "BETTING" || s.settlement)
          throw fail("Cancellation only allowed before reservation");
        const active = s.accounts.get(accountKey(account));
        if (!active) return { ok: true, refund: 0 };
        const request = {
          ...routeOf(s),
          ...account,
          requestId: randomUUID(),
          expectedBetDigest: s.digest,
        };
        const response = check(await invoke(s, "cancelBet", request));
        validateHeader(s, response);
        if (
          response.success !== true ||
          moneyToScore(response.refundAmount) !== active.amount ||
          !Number.isSafeInteger(Number(response.betRevision)) ||
          Number(response.betRevision) !== s.revision + 1 ||
          response.state !== "BETTING" ||
          !response.betDigest
        )
          throw fail("Cancellation response mismatch", "FINANCE_RESPONSE_INVALID");
        s.revision = Number(response.betRevision);
        s.digest = response.betDigest;
        s.accounts.delete(accountKey(account));
        return { ok: true, refund: active.amount, balance: moneyToScore(response.currency) };
      });
      return record.task as Promise<FinanceCancelResult>;
    },
    settle(
      table: FinanceTable,
      round: object,
      results: readonly FinanceSettlementInput[],
      outcome: unknown,
      { mode = "NORMAL" }: { mode?: string } = {},
    ): Promise<FinanceSettlementResult> {
      const s = state(table, round),
        outcomeHash = hash(outcome);
      if (results.some((item) => item.netScore !== undefined)) mode = "BANKER_NET";
      if (!["NORMAL", "VOID_REFUND", "BANKER_NET"].includes(mode))
        throw fail("Invalid settlement mode");
      const items = settlementItems(s, results, outcome);
      const signature = hash({ items, outcomeHash, mode });
      if (s.settlement) {
        if (signature !== s.settlement.signature) throw fail("Settlement content changed");
        return s.settlement.task!;
      }
      const settlement: RoundSettlement = { signature, id: randomUUID() };
      s.settlement = settlement;
      settlement.task = enqueue(s, async () => {
        if (!items.length) {
          s.phase = "SETTLED";
          return { ok: true, balances: new Map<number, number>() };
        }
        // Settlement PrePay for the final outcomeHash (may follow open-reveal
        // force-lose). Distinct from retrying a failed pre-reveal PrePay.
        // Zero payout (all item.payout == 0): skip second PrePay; B settles
        // without matching the old reserve (NORMAL). Positive payout still
        // reserves the final result only — never replaceReservationId.
        if (
          (mode === "NORMAL" || mode === "BANKER_NET") &&
          !isZeroPayoutItems(items)
        ) {
          const rejected = (round as { seatRejectedPrepayOutcome?: unknown }).seatRejectedPrepayOutcome;
          if (rejected != null && hash(rejected) === outcomeHash && !s.reservation)
            throw fail("Open-reveal PrePay already refused this outcome", "INSUFFICIENT_POOL");
          await reserveNow(s, items, outcomeHash, "", true, true);
        }
        const response = check(
          await invoke(s, "settlement", {
            ...routeOf(s),
            settlementId: settlement.id,
            reservationId: s.reservation?.id || "",
            betDigest: s.digest,
            outcomeHash,
            mode,
            items,
          }),
        );
        validateHeader(s, response);
        if (
          response.settlementId !== settlement.id ||
          response.state !== (mode === "VOID_REFUND" ? "VOIDED" : "SETTLED") ||
          !Array.isArray(response.items) ||
          response.items.length !== items.length
        )
          throw fail("Settlement response mismatch", "FINANCE_RESPONSE_INVALID");
        const balances = new Map<number, number>();
        for (const item of response.items) {
          if (
            item.code !== 0 ||
            !items.some((expected) => expected.userId === item.userId) ||
            balances.has(item.userId)
          )
            throw fail("Settlement account mismatch", "FINANCE_RESPONSE_INVALID");
          balances.set(item.userId, moneyToScore(item.currency));
        }
        s.phase = response.state;
        return { ok: true, balances };
      });
      return settlement.task;
    },
    renew(table: FinanceTable, round: object): Promise<void> {
      const s = state(table, round);
      return enqueue(s, async () => {
        if (
          s.phase !== "RESERVED" ||
          !s.reservation ||
          s.reservation.expiresAt - Math.floor(clock() / 1000) > 40
        )
          return;
        const response = check(
          await invoke(s, "renewReservation", {
            ...routeOf(s),
            requestId: randomUUID(),
            reservationId: s.reservation.id,
            betDigest: s.digest,
            outcomeHash: s.reservation.outcomeHash,
            extendSeconds:
              s.reservation.mode === "LIABILITY_CAP"
                ? SEAT_LIABILITY_CAP_TIMEOUT_SECONDS
                : 60,
          }),
        );
        validateHeader(s, response);
        if (
          response.success !== true ||
          response.reservationId !== s.reservation.id ||
          Number(response.expiresAt) < s.reservation.expiresAt
        )
          throw fail("Renewal response mismatch", "FINANCE_RESPONSE_INVALID");
        s.reservation.expiresAt = Number(response.expiresAt);
      });
    },
    getPoolControlDecision(
      request: PoolControlDecisionRequest,
    ): Promise<PoolControlDecisionResponse | null | undefined> {
      return common.finance("getPoolControlDecision", request, request.agent);
    },
  });
}
