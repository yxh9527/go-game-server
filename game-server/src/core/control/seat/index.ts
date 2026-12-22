export {
  hasLiveHuman,
  computeZjhPayouts,
  evaluateZjhShowdown,
  findStrongerRobotUpgrade,
  buildZjhCandidates,
  applyZjhDecision,
  selectZjhControl,
  humanNetWin as zjhHumanNetWin,
  buildZjhPrepayItems,
  dealZjhInitialHoles,
  isZjhDealControllable,
  ensureZjhDealControllable,
  ensureZjhReservedOrForceLose,
} from "./zjh-control";
export type {
  HumanLiability,
  ZjhShowdownEval,
  ZjhRobotUpgrade,
  ZjhControlPayload,
} from "./zjh-control";

export {
  hasLiveHuman as hasNiuniuLiveHuman,
  controllableRobots,
  remainingDeckCards,
  humanStake,
  humanLiability,
  computeNiuniuPayouts,
  evaluateNiuniuShowdown,
  findStrongerHole,
  findNiuniuRobotUpgrade,
  buildNiuniuCandidates,
  applyNiuniuDecision,
  selectNiuniuControl,
  humanNetScore,
  buildNiuniuPrepayItems,
  humanVisibleCardCount,
  dealNiuniuInitialHoles,
  isNiuniuHumanDealControllable,
  canForceNiuniuHumanLose,
  ensureNiuniuDealControllable,
  ensureNiuniuReservedOrForceLose,
  weakenHumanUnseenHole,
  forceNiuniuHumanLose,
} from "./niuniu-control";
export type {
  NiuniuRobotUpgrade,
  NiuniuControlPayload,
  NiuniuShowdownEval,
} from "./niuniu-control";

export { buildSeatPrepayOutcome } from "./prepay-outcome";
export type { SeatPrepayOutcome } from "./prepay-outcome";

export {
  hasLiveHuman as hasSgayLiveHuman,
  controllableRobots as sgayControllableRobots,
  remainingDeckCards as sgayRemainingDeckCards,
  computeSgayPayouts,
  humanLiability as sgayHumanLiability,
  evaluateSgayShowdown,
  findSgayRobotUpgrade,
  buildSgayCandidates,
  applySgayDecision,
  selectSgayControl,
  humanNetScore as sgayHumanNetScore,
  buildSgayPrepayItems,
  dealSgayInitialHoles,
  isSgayDealControllable,
  ensureSgayDealControllable,
  ensureSgayReservedOrForceLose,
} from "./sgay-control";
export type {
  SgayRobotUpgrade,
  SgayControlPayload,
  SgayShowdownEval,
} from "./sgay-control";

export {
  hasLiveHuman as hasSssLiveHuman,
  controllableRobots as sssControllableRobots,
  remainingDeckCards as sssRemainingDeckCards,
  humanStake as sssHumanStake,
  humanLiability as sssHumanLiability,
  computeSssPayouts,
  evaluateSssShowdown,
  findSssRobotUpgrades,
  buildSssCandidates,
  applySssDecision,
  selectSssControl,
  humanNetScore as sssHumanNetScore,
  buildSssPrepayItems,
  dealSssInitialHoles,
  isSssDealControllable,
  ensureSssDealControllable,
  ensureSssReservedOrForceLose,
} from "./sss-control";
export type {
  SssRobotUpgrade,
  SssControlPayload,
  SssShowdownEval,
} from "./sss-control";

export {
  hasLiveHuman as hasBlackjackLiveHuman,
  dealerHolePublic,
  humanStake as blackjackHumanStake,
  humanLiability as blackjackHumanLiability,
  resolvedDealerCards,
  computeBlackjackHumanScore,
  evaluateBlackjackShowdown,
  findBlackjackDealerPlan,
  buildBlackjackCandidates,
  applyBlackjackDecision,
  selectBlackjackControl,
  buildBlackjackPrepayItems,
  blackjackItemsNeedPrepay,
  isPrepayBusinessValidationReject,
  isBlackjackPrepayValidationError,
  canForceBlackjackHumanLose,
  ensureBlackjackDealControllable,
  ensureBlackjackReservedOrForceLose,
} from "./blackjack-control";
export type {
  BlackjackDealerPlan,
  BlackjackControlPayload,
  BlackjackShowdownEval,
} from "./blackjack-control";
