import { requestControl } from "../../shared/tournament-control.ts";
import { devControlSecret } from "./control.ts";
import {
  createTournamentIdempotency,
  tournamentRequestKey,
} from "../../shared/tournament-idempotency.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type {
  DevelopmentMatchPaymentRuntime,
  DevelopmentPaymentAuthority,
  DevelopmentPaymentPlan,
  DevelopmentPaymentOperation,
  DevelopmentPaymentResult,
  DevelopmentPaymentLedgerEntry,
  DevelopmentMoneyResult,
} from "./payment-types.ts";

// Development-only idempotent payment simulator. Production must inject authority.
export function createDevMatchPayments(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as DevelopmentMatchPaymentRuntime;
  const dedup = createTournamentIdempotency(rawRuntime);
  const cached = (authority: DevelopmentPaymentAuthority): DevelopmentPaymentAuthority =>
    Object.fromEntries(
      (["charge", "refund", "award"] as const).map((operation) => [
        operation,
        (plan: DevelopmentPaymentPlan, includeService?: boolean) =>
          dedup.run(
            "payment:" +
              tournamentRequestKey({
                agentId: plan.agentId,
                matchId: plan.matchId,
                operation,
                plan,
                includeService,
              }),
            () => authority[operation](plan, includeService),
          ),
      ]),
    ) as DevelopmentPaymentAuthority;
  if (runtime.config?.game_server) {
    const secret = runtime.config.match_control_secret || devControlSecret;
    const invoke = (
      operation: DevelopmentPaymentOperation,
      plan: DevelopmentPaymentPlan,
      more: { includeService?: boolean } = {},
    ) =>
      requestControl<DevelopmentPaymentResult>(runtime.config!.game_server!, secret, {
        action: "payment",
        agentId: plan.agentId,
        matchId: plan.matchId,
        operation,
        plan,
        ...more,
      });
    return cached({
      charge: (plan) => invoke("charge", plan),
      refund: (plan, includeService) => invoke("refund", plan, { includeService }),
      award: (plan) => invoke("award", plan),
    });
  }
  const ledger = (runtime.tournamentPayments ||= new Map<string, DevelopmentPaymentLedgerEntry>());
  return cached({
    async award(plan) {
      const old = ledger.get(plan.key);
      if (old) return structuredClone(old);
      if (
        plan.kind !== "money" ||
        plan.currency !== "CNY" ||
        !Number.isSafeInteger(plan.amount) ||
        plan.amount! <= 0
      )
        throw new Error("local award currency/tickets are not configured");
      const result = (await runtime.rpc.common.credit(plan.userId, plan.amount!)) as
        DevelopmentMoneyResult | null | undefined;
      if (result?.ok !== true) throw new Error("award failed");
      const receipt = { key: plan.key, amount: plan.amount, currency: plan.currency };
      ledger.set(plan.key, receipt);
      return structuredClone(receipt);
    },
    async charge(plan) {
      if (ledger.has(plan.key)) return structuredClone(ledger.get(plan.key)!);
      if (plan.ticketCount || plan.ticketCredit)
        throw new Error("development ticket payment is not configured");
      const result = plan.total
        ? ((await runtime.rpc.common.debit(plan.userId, plan.total)) as
            DevelopmentMoneyResult | null | undefined)
        : { ok: true };
      if (result?.ok !== true) throw Object.assign(new Error("余额不足"), { status: 409 });
      const receipt: DevelopmentPaymentLedgerEntry = {
        key: plan.key,
        paidGold: plan.gold,
        paidService: plan.service,
        currency: plan.currency,
        refunded: false,
      };
      ledger.set(plan.key, receipt);
      return structuredClone(receipt);
    },
    async refund(plan, includeService) {
      const receipt = ledger.get(plan.key);
      if (!receipt) return { key: plan.key, currency: plan.currency, refunded: 0, uncharged: true };
      if (receipt.refunded) return structuredClone(receipt.refunded);
      const amount = receipt.paidGold! + receipt.paidService!;
      const result = amount
        ? ((await runtime.rpc.common.credit(plan.userId, amount)) as
            DevelopmentMoneyResult | null | undefined)
        : { ok: true };
      if (result?.ok !== true) throw new Error("refund failed");
      receipt.refunded = { key: plan.key, refunded: amount, currency: receipt.currency };
      return structuredClone(receipt.refunded);
    },
  });
}
