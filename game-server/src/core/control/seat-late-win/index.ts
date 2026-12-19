export type { HumanLiability, LateWinDecideInput, LateWinDecision } from "./types";
export { decideLateWin } from "./decide";

export {
  hasShowdownHuman,
  evaluateHoldemShowdown,
  findHoldemLosePlan,
  buildHoldemLateWinCandidates,
  applyHoldemLateWinDecision,
  selectHoldemLateWin,
} from "./holdem";
export type {
  HoldemLateWinPayload,
  HoldemLosePlan,
  HoldemShowdownEval,
} from "./holdem";

export {
  estimateMahjongWinLiability,
  findSelfDrawBreakCard,
  isDrawnVisibleToOwner,
  applySelfDrawBreak,
  findMahjongLosePlan,
  buildMahjongLateWinCandidates,
  applyMahjongLateWinDecision,
  selectMahjongLateWin,
} from "./mahjong";
export type {
  MahjongLateWinPayload,
  MahjongLosePlan,
  MahjongWinEstimate,
  MahjongWinTarget,
} from "./mahjong";
