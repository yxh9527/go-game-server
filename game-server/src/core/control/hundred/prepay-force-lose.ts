import type { ControlCandidate, ControlDecision } from "../types";

export function decisionFromLoseCandidate(candidate: ControlCandidate): ControlDecision {
  return {
    mode: candidate.mode,
    selectedCandidateId: candidate.id,
    maxPayout: candidate.payout,
    decisionId: "prepay-force-lose",
    reason: "PREPAY_FAILED_FORCE_LOSE",
    candidate,
  };
}

function isPoolRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; message?: unknown };
  const code = String(value.code || "").toUpperCase();
  const message = String(value.message || "").toUpperCase();
  return (
    code === "INSUFFICIENT_POOL" ||
    code === "NO_ENOUGH_POOL" ||
    code === "NO_ENOUGH_POOL_MONEY" ||
    /\b(?:INSUFFICIENT_POOL|NO_ENOUGH_POOL(?:_MONEY)?)\b/.test(message)
  );
}

/**
 * Unified open-reveal / settle PrePay gate for all controlled games.
 *
 * Product sequence (locked):
 *   natural/current result → PrePay once → on any failure forceLose (rewrite
 *   only unrevealed cards) → then commit fair once → broadcast.
 *
 * Forbidden: control/rewrite cards before this PrePay; commit fair before a
 * forceLose rewrite. Do not retry PrePay for the original winning outcome.
 * Settlement may later reserve the **final** lose outcomeHash (separate step).
 */
export async function ensureReservedOrForceLose(options: {
  tryReserve: () => Promise<void>;
  /** Apply PLAYER_LOSE / banker-lose using only unrevealed cards. */
  forceLose: () => void;
  /** Optional table/hand marker for settlement log tracing. */
  mark?: { prepayForceLose?: boolean };
  log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  context?: string;
  /**
   * Local validation / param errors must not rewrite cards. Default: any
   * failure forceLoses (RPC timeout, pool reject, uncertain ack, …).
   */
  shouldForceLose?: (error: unknown) => boolean;
}): Promise<void> {
  try {
    await options.tryReserve();
  } catch (error) {
    if (options.shouldForceLose && !options.shouldForceLose(error)) {
      options.log?.error?.(
        "PrePay validation/params failed; not forcing lose",
        error,
      );
      throw error;
    }
    options.forceLose();
    if (options.mark) options.mark.prepayForceLose = true;
    const message = isPoolRefusal(error)
      ? "PrePay refused by payout pool; forcing PLAYER_LOSE without retry"
      : options.context ?? "PrePay failed once; forcing PLAYER_LOSE without retry";
    if (isPoolRefusal(error)) options.log?.warn?.(message, error);
    else options.log?.error?.(message, error);
  }
}
