export type {
  ElectronicSpecialKind,
  ElectronicOutcomeMeta,
  ElectronicPayoutSample,
  ClassifyByPayoutOpts,
  PickLoseReason,
  PickLoseResult,
  FanBoDanContext,
  FanBoDanAdapter,
} from "./types";

export { classifyByPayout, pickLoseCandidate, pickWinCandidate } from "./special";

export {
  noopFanBoDanAdapter,
  setFanBoDanAdapter,
  getFanBoDanAdapter,
} from "./fan-bo-dan";

export {
  isArcadeTurntableTable,
  splitAreaLiability,
  createTurntableFanBoDanAdapter,
} from "./turntable-fan-bo-dan";
export type {
  SplitAreaLiability,
  TurntableFanBoDanPayload,
} from "./turntable-fan-bo-dan";
