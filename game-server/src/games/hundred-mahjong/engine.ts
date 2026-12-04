const { createBairenEngine } = await import("../../core/bairen-engine");
const { default: adapter } = await import("./hand");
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
