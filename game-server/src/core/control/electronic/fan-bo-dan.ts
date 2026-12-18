import type { FanBoDanAdapter, FanBoDanContext } from "./types";

/**
 * Default no-op. Boot registers `createTurntableFanBoDanAdapter()` for arcade
 * turntables (roomType 53..57); tests may restore this via setFanBoDanAdapter.
 */
export const noopFanBoDanAdapter: FanBoDanAdapter = {
  id: "noop",
  enabled() {
    return false;
  },
  transformCandidates(cands: unknown[], _ctx: FanBoDanContext) {
    return cands;
  },
};

let activeAdapter: FanBoDanAdapter = noopFanBoDanAdapter;

export function setFanBoDanAdapter(adapter: FanBoDanAdapter | null | undefined): void {
  activeAdapter = adapter ?? noopFanBoDanAdapter;
}

export function getFanBoDanAdapter(): FanBoDanAdapter {
  return activeAdapter;
}
