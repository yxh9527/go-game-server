/** Special electronic/arcade outcome labels for pool-control filtering. */
export type ElectronicSpecialKind =
  | "TONG_CHI"
  | "TONG_PEI"
  | "HIGH_PAYOUT"
  | "FAN_BO_DAN"
  | "NONE";

export interface ElectronicOutcomeMeta {
  kind: ElectronicSpecialKind;
  winningAreaCount?: number;
  payoutScore?: number;
  /** Human payout on reverse areas 16..30 (turntable fan-bo-dan). */
  reversePayoutScore?: number;
  /** Human payout on normal areas 1..15. */
  normalPayoutScore?: number;
}

/** Sample used by pickLose / pickWin; kind may be pre-labeled or classified. */
export interface ElectronicPayoutSample {
  payoutScore: number;
  kind?: ElectronicSpecialKind;
  winningAreaCount?: number;
}

export interface ClassifyByPayoutOpts {
  /** All sample payouts; used for the high-percentile threshold. */
  samplePayouts?: readonly number[];
  /** candidate >= natural * factor → HIGH_PAYOUT. Default 3. */
  naturalFactor?: number;
  /** candidate >= this percentile of samples → HIGH_PAYOUT. Default 0.9. */
  percentile?: number;
}

export type PickLoseReason = "ORDINARY_MIN" | "SPECIAL_MIN_FALLBACK";

export interface PickLoseResult<T extends ElectronicPayoutSample = ElectronicPayoutSample> {
  sample: T;
  reason: PickLoseReason;
}

export interface FanBoDanContext {
  table: unknown;
  naturalPayoutScore: number;
  /** BairenAdapter (or Pick betNet) when invoked from buildBairenCandidates. */
  adapter?: unknown;
  io?: unknown;
}

/**
 * Product-confirmed fan-bo-dan modes register here.
 * transformCandidates may drop/reorder/replace candidates before pool decision.
 */
export interface FanBoDanAdapter<TCandidate = unknown> {
  id: string;
  enabled(table: unknown): boolean;
  transformCandidates(cands: TCandidate[], ctx: FanBoDanContext): TCandidate[];
}
