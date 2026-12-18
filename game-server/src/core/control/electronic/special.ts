import type {
  ClassifyByPayoutOpts,
  ElectronicPayoutSample,
  ElectronicSpecialKind,
  PickLoseResult,
} from "./types";

const SPECIAL_KINDS = new Set<ElectronicSpecialKind>([
  "TONG_CHI",
  "TONG_PEI",
  "HIGH_PAYOUT",
  "FAN_BO_DAN",
]);

/** Inclusive percentile index: floor((n-1)*p) on an ascending sample. */
function percentileThreshold(sortedAsc: readonly number[], percentile: number): number {
  if (!sortedAsc.length) return 0;
  const p = Math.min(1, Math.max(0, percentile));
  const idx = Math.floor((sortedAsc.length - 1) * p);
  return sortedAsc[idx]!;
}

/** Heuristic: extreme payout vs natural and/or sample distribution → HIGH_PAYOUT. */
export function classifyByPayout(
  naturalPayout: number,
  candidatePayout: number,
  opts: ClassifyByPayoutOpts = {},
): ElectronicSpecialKind {
  const factor = opts.naturalFactor ?? 3;
  const pct = opts.percentile ?? 0.9;
  if (naturalPayout > 0 && candidatePayout >= naturalPayout * factor) {
    return "HIGH_PAYOUT";
  }
  const samplePayouts = opts.samplePayouts;
  if (samplePayouts && samplePayouts.length > 0) {
    const sorted = [...samplePayouts].sort((a, b) => a - b);
    // Strict >: flat distributions must not mark every sample HIGH_PAYOUT.
    const threshold = percentileThreshold(sorted, pct);
    if (candidatePayout > threshold) return "HIGH_PAYOUT";
  }
  return "NONE";
}

function kindOf(sample: ElectronicPayoutSample): ElectronicSpecialKind {
  return sample.kind ?? "NONE";
}

function isSpecial(sample: ElectronicPayoutSample): boolean {
  return SPECIAL_KINDS.has(kindOf(sample));
}

/**
 * Prefer ordinary (non HIGH_PAYOUT / TONG_*) min payout.
 * If every sample is special, fall back to the cheapest special.
 */
export function pickLoseCandidate<T extends ElectronicPayoutSample>(
  samples: readonly T[],
): PickLoseResult<T> | null {
  if (!samples.length) return null;
  let ordinaryMin: T | null = null;
  let specialMin: T | null = null;
  for (const sample of samples) {
    if (isSpecial(sample)) {
      if (!specialMin || sample.payoutScore < specialMin.payoutScore) specialMin = sample;
      continue;
    }
    if (!ordinaryMin || sample.payoutScore < ordinaryMin.payoutScore) ordinaryMin = sample;
  }
  if (ordinaryMin) return { sample: ordinaryMin, reason: "ORDINARY_MIN" };
  if (specialMin) return { sample: specialMin, reason: "SPECIAL_MIN_FALLBACK" };
  return null;
}

/** Max payout; specials allowed (player-win / high exposure candidate). */
export function pickWinCandidate<T extends ElectronicPayoutSample>(
  samples: readonly T[],
): T | null {
  if (!samples.length) return null;
  let best = samples[0]!;
  for (let i = 1; i < samples.length; i += 1) {
    const sample = samples[i]!;
    if (sample.payoutScore > best.payoutScore) best = sample;
  }
  return best;
}
