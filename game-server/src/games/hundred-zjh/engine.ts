import { createBairenEngine } from "../../core/hundred/bairen/engine";
import adapter from "./hand";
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
