import type { ScratchReelProfile } from "./types";
/** Expand each game's circular strip recipe and freeze the sampler input. */
export function scratchReelProfile({ rows, length, prefix, cycle, offsets }: {
  rows: number;
  length: number;
  prefix: readonly number[];
  cycle: readonly number[];
  offsets: readonly number[];
}): ScratchReelProfile {
  return Object.freeze({
    rows,
    strips: Object.freeze(
      offsets.map((offset) => Object.freeze(Array.from({ length }, (_, index) => {
        const stop = (index + offset) % length;
        return prefix[stop] ?? cycle[(stop + offset) % cycle.length];
      }))),
    ),
  });
}
