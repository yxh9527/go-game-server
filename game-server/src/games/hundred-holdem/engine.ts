import { rel } from "../../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { createBairenEngine } = await rel<typeof import("../../core/bairen-engine.ts")>(
  import.meta.url,
  "../../core/bairen-engine.ts",
  v,
);
const { default: adapter } = await rel<typeof import("./hand.ts")>(import.meta.url, "./hand.ts", v);
export const {
  PHASE,
  historyList,
  historyDetail,
  configuredOdds,
  roadSnapshot,
  createHand,
  visibleCards,
  resultCards,
  betAreaTotals,
  roomSnapshot,
  beginRound,
  acceptBet,
  settleRound,
  tick,
} = createBairenEngine(adapter);
