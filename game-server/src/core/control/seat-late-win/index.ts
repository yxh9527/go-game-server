export type { HumanLiability, LateWinDecideInput, LateWinDecision } from "./types";
export { decideLateWin } from "./decide";

export {
  hasShowdownHuman,
  evaluateHoldemShowdown,
  findHoldemLosePlan,
  buildHoldemLateWinCandidates,
  applyHoldemLateWinDecision,
  selectHoldemLateWin,
  humanNetWin as holdemHumanNetWin,
  buildHoldemPrepayItems,
  forceHoldemHumanLose,
  ensureHoldemReservedOrForceLose,
  dealHoldemInitialHoles,
  canForceHoldemHumanLose,
  ensureHoldemDealControllable,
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
  clearMahjongHuOfferFinance,
  commitMahjongHuOffer,
  mahjongActiveFinanceRounds,
  humanHuTargetFromOffers,
  selfDrawHuTarget,
  mahjongHuOfferKey,
  reserveMahjongHuOffer,
  voidMahjongHuOffer,
  voidMahjongActiveHuOffers,
  selectMahjongLateWin,
} from "./mahjong";
export type {
  MahjongLateWinPayload,
  MahjongLosePlan,
  MahjongWinEstimate,
  MahjongWinTarget,
} from "./mahjong";
