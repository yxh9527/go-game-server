// Persistent payment ownership lives in data-center, behind the common facade.
// This adapter never keeps a local financial receipt or fabricates a success.
import type {
  TournamentPaymentPlan,
  TournamentPaymentOperation,
  TournamentPaymentAuthority,
  TournamentPaymentState,
  TournamentPaymentError,
} from "../../shared/tournament-payment-types.ts";
import type {
  MatchRegistrationPaymentContext,
  MatchPaymentEntry,
  MatchPaymentReceipt,
  MatchPaymentFailure,
} from "./registration-types.ts";
import type { MatchAwardContext, MatchConfiguredAward } from "./award-types.ts";

export function createMatchPayments(common: TournamentPaymentAuthority | null | undefined) {
  if (typeof common?.matchPayment !== "function")
    throw new Error("Tournament payment authority is not configured");
  async function invoke(
    operation: TournamentPaymentOperation,
    plan: TournamentPaymentPlan,
    includeService = false,
  ) {
    try {
      return await common!.matchPayment(operation, plan, includeService);
    } catch (rawError) {
      const error = rawError as TournamentPaymentError;
      if (Number(error.status) >= 500) {
        try {
          const state = (await common!.matchPayment("query", plan)) as TournamentPaymentState;
          if (operation === "charge" && state.status === "charged") return state.receipt;
          if (operation === "refund" && state.status === "refunded") return state.refund;
          if (operation === "award" && state.status === "paid") return state.receipt;
        } catch {}
      }
      throw error;
    }
  }
  return Object.freeze({
    charge: (plan: TournamentPaymentPlan) => invoke("charge", plan),
    refund: (plan: TournamentPaymentPlan) => invoke("refund", plan, true),
    award: (plan: TournamentPaymentPlan) => invoke("award", plan),
    query: (plan: TournamentPaymentPlan) => common!.matchPayment("query", plan),
  });
}

export async function processRegistrationPayment(
  id: unknown,
  uid: number,
  paymentKey: string | undefined,
  context: MatchRegistrationPaymentContext,
): Promise<MatchPaymentEntry | null | undefined> {
  const {
    registrationTransaction,
    payments,
    now,
    registrationOpen,
    verifyTournamentCharge,
    notify,
    fail,
    paymentEntry,
  } = context;
  // Authority acquires this same SQL match lock. Never call it while a
  // streamed withMatch transaction is open, or both requests would deadlock.
  for (let step = 0; step < 2; step++) {
    const snapshot = await registrationTransaction(id, (row, state) => {
      const e = paymentEntry(state, uid, paymentKey);
      if (!e) return null;
      // Apply the current full-refund rule to existing schedules and matches.
      row.refund_service_fee = 1;
      if (e.status === "pending" && !registrationOpen(row, e, state.clock, now()))
        e.status = "refund_pending";
      return structuredClone({ entry: e, policy: 1 });
    });
    if (!snapshot) return null;
    const { entry, policy } = snapshot,
      plan = entry.plan;
    if (!["pending", "refund_pending"].includes(entry.status)) return entry;
    let receipt: MatchPaymentReceipt | null | undefined, error: unknown;
    try {
      if (plan.total > 0 || plan.ticketCount > 0) {
        if (!payments?.charge || !payments?.refund) throw fail(503, "比赛权威扣退款接口尚未接入");
        if (entry.status === "refund_pending" && plan.service > 0 && ![0, 1].includes(policy))
          throw fail(409, "尚未明确取消比赛时的服务费退款规则");
        receipt = (
          entry.status === "pending"
            ? await payments.charge(plan)
            : await payments.refund(plan, policy === 1)
        ) as MatchPaymentReceipt | null | undefined;
      } else receipt = entry.status === "pending" ? { key: plan.key } : { refunded: 0 };
      if (entry.status === "pending") {
        if (!receipt || receipt.key !== plan.key) throw fail(503, "扣款凭证不匹配");
        if (plan.ticketCredit) verifyTournamentCharge(plan, receipt);
        else {
          if (
            plan.total > 0 &&
            (receipt.paidGold !== plan.gold ||
              receipt.paidService !== plan.service ||
              receipt.currency !== plan.currency)
          )
            throw fail(503, "扣款费用或币种凭证不匹配");
          if (
            plan.ticketCount > 0 &&
            (receipt.paidTicketCount !== plan.ticketCount || receipt.ticketId !== plan.ticketId)
          )
            throw fail(503, "门票扣款凭证不匹配");
        }
      } else {
        if (!receipt) throw fail(503, "缺少退款凭证");
        if (plan.total || plan.ticketCount) {
          if (receipt.key !== plan.key || receipt.currency !== plan.currency)
            throw fail(503, "退款凭证或币种不匹配");
          if (receipt.uncharged === true) {
            if (entry.receipt || receipt.refunded !== 0)
              throw fail(503, "已扣款记录不能按未支付完成退款");
          } else if (plan.ticketCredit) {
            const charge = entry.receipt || receipt.chargeReceipt,
              { cash, tickets } = verifyTournamentCharge(plan, charge);
            if (receipt.refunded !== cash || receipt.restoredTickets !== tickets)
              throw fail(503, "原票据抵扣退款凭证不匹配");
          } else if (
            receipt.refunded !== plan.gold + (policy === 1 ? plan.service : 0) ||
            (plan.ticketCount > 0 && receipt.restoredTickets !== plan.ticketCount)
          )
            throw fail(503, "退款金额或门票凭证不匹配");
        }
      }
    } catch (caught) {
      error = caught;
    }
    const current = await registrationTransaction(id, (row, state) => {
      const e = paymentEntry(state, uid, plan.key);
      if (!e || !["pending", "refund_pending"].includes(e.status)) return e;
      if (error) {
        e.lastError = String((error as MatchPaymentFailure).message).slice(0, 300);
        if ((error as MatchPaymentFailure).status === 409 && e.status === "pending" && !e.receipt)
          e.status = "failed";
      } else if (entry.status === "pending") {
        e.receipt = receipt;
        e.status =
          e.status === "pending" && registrationOpen(row, e, state.clock, now())
            ? "registered"
            : "refund_pending";
        if (e.status === "registered" && e.late) e.paidAt = now();
        delete e.lastError;
      } else {
        e.refund = receipt;
        e.status = "refunded";
        delete e.lastError;
      }
      notify(row, state);
      return structuredClone(e);
    });
    if (error || current?.status !== "refund_pending") return current;
  }
  return registrationTransaction(id, (_row, state) => paymentEntry(state, uid, paymentKey) || null);
}

export async function processTournamentAwards(
  id: unknown,
  context: MatchAwardContext,
): Promise<void> {
  const { withMatch, runtime, payments, participant, validateTournamentFinalRanks, fail, notify } =
    context;
  await withMatch(id, (row, state) => {
    if (Number(row.state) !== 3) return;
    validateTournamentFinalRanks(Object.values(state.registrations).filter(participant));
    if (state.prizes) return;
    const config = JSON.parse(row.award_json || "[]") as MatchConfiguredAward[];
    state.prizes = [];
    for (const e of Object.values(state.registrations).filter(participant)) {
      const items = config.find((a) => Number(a.rank) === e.rank)?.items || [];
      for (const [index, item] of items.entries())
        state.prizes.push({
          status: "pending",
          plan: {
            key: "match:" + e.agentId + ":" + row.id + ":award:" + e.userId + ":" + index,
            agentId: e.agentId,
            matchId: Number(row.id),
            userId: e.userId,
            kind: item.kind,
            currency: item.currency || row.currency!,
            amount: Number(item.amount),
            ticketId: Number(item.ticketId || 0),
          },
        });
    }
    state.awardsPending = state.prizes.length > 0;
  });
  const plans = await withMatch(id, (row, state) =>
    Number(row.state) === 3
      ? state
          .prizes!.filter((p) => p.status !== "paid")
          .slice(0, 32)
          .map((p) => structuredClone(p.plan))
      : [],
  );
  for (const plan of plans) {
    let receipt: MatchPaymentReceipt | null | undefined, error: unknown;
    try {
      if (!payments?.award) throw fail(503, "比赛奖励权威发放接口尚未接入");
      receipt = (await payments.award(plan)) as MatchPaymentReceipt | null | undefined;
      if (
        receipt?.key !== plan.key ||
        receipt.amount !== plan.amount ||
        receipt.currency !== plan.currency ||
        (plan.kind === "ticket" &&
          (receipt.kind !== "ticket" || receipt.ticketId !== plan.ticketId))
      )
        throw fail(503, "奖励凭证不匹配");
    } catch (caught) {
      error = caught;
    }
    await withMatch(id, (_row, state) => {
      const prize = state.prizes?.find((p) => p.plan.key === plan.key);
      if (!prize || prize.status === "paid") return;
      if (error) prize.lastError = String((error as MatchPaymentFailure).message).slice(0, 300);
      else {
        prize.receipt = receipt;
        prize.status = "paid";
        delete prize.lastError;
      }
    });
  }
  const ready = await withMatch(id, (row, state) => {
    if (Number(row.state) !== 3) return false;
    state.awardsPending = state.prizes!.some((p) => p.status !== "paid");
    return !state.awardsPending && (!state.awardsNotified || state.awardsDeliveryVersion !== 2);
  });
  if (ready && runtime.tournamentTables?.awards) {
    const data = await withMatch(id, (row, s) => ({
      row,
      gameServerInstanceId: s.gameServerInstanceId,
      results: Object.values(s.registrations)
        .filter(participant)
        .map((e) => ({
          uid: e.userId,
          rank: e.rank,
          award: s
            .prizes!.filter((p) => p.plan.userId === e.userId && p.plan.kind === "money")
            .reduce((n, p) => n + p.plan.amount, 0),
          ticketNum: s
            .prizes!.filter((p) => p.plan.userId === e.userId && p.plan.kind === "ticket")
            .reduce((n, p) => n + p.plan.amount, 0),
        })),
    }));
    await runtime.tournamentTables.awards(data.row, data.results, data.gameServerInstanceId);
    await withMatch(id, (_r, s) => {
      s.awardsNotified = true;
      s.awardsDeliveryVersion = 2;
    });
  }
  const cleanupRow = await withMatch(id, (row, state) =>
    state.awardsNotified && !state.awardsPending && !state.tablesReleased
      ? { row: structuredClone(row), gameServerInstanceId: state.gameServerInstanceId }
      : null,
  );
  if (cleanupRow && runtime.tournamentTables?.cleanup) {
    const result = await runtime.tournamentTables.cleanup(
      cleanupRow.row,
      cleanupRow.gameServerInstanceId,
    );
    if (result?.released === true)
      await withMatch(id, (row, state) => {
        if (state.awardsPending || !state.awardsNotified) return;
        state.tablesReleased = true;
        state.tables = [];
        notify(row, state);
      });
  }
}
