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

/**
 * Await PrePay exactly once. On failure, force PLAYER_LOSE and continue reveal
 * without a second PrePay — settlement may still fail later, but the shown
 * outcome is already player-lose.
 */
export async function ensureReservedOrForceLose(options: {
  tryReserve: () => Promise<void>;
  forceLose: () => void;
  log?: { error?(...args: unknown[]): void };
  context?: string;
}): Promise<void> {
  try {
    await options.tryReserve();
  } catch (error) {
    options.forceLose();
    options.log?.error?.(
      options.context ?? "PrePay failed once; forcing PLAYER_LOSE without retry",
      error,
    );
  }
}
