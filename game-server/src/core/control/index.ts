export type {
  ControlMode,
  ControlCandidate,
  ControlDecisionRequest,
  ControlDecision,
  ControlAuditRecord,
  PoolControlRpcRequest,
  PoolControlRpcResponse,
  PoolControlFinance,
  ControlError,
} from "./types";

export { decidePoolControl, createPoolControlClient } from "./pool-client";
export {
  appendControlAudit,
  setControlAuditSink,
  setControlAuditLogger,
} from "./audit";
export type { ControlAuditSink, ControlAuditLogger } from "./audit";
export { selectControlCandidate } from "./orchestrator";
export type { ControlOrchestratorDeps, SelectControlCandidateInput } from "./orchestrator";
export {
  calculateBaccaratPayment,
  hasHumanBets,
  humanLiability,
  buildBaccaratCandidates,
  buildBaccaratBankerCandidates,
  applyBaccaratDecision,
  selectBaccaratControl,
  selectBaccaratBankerControl,
  calculateDragonTigerPayment,
  buildDragonTigerCandidates,
  buildDragonTigerBankerCandidates,
  applyDragonTigerDecision,
  selectDragonTigerControl,
  selectDragonTigerBankerControl,
  hasHumanBanker,
  humanBankerNet,
  bankerTableLiability,
  hasBairenHumanBets,
  bairenHumanLiability,
  buildBairenCandidates,
  applyBairenDecision,
  selectBairenControl,
  decisionFromLoseCandidate,
  ensureReservedOrForceLose,
} from "./hundred/index";
export type {
  BaccaratControlPayload,
  BaccaratCandidateOptions,
  HumanLiability,
  DragonTigerControlPayload,
  DragonTigerCandidateOptions,
  BairenControlPayload,
  BairenCandidateOptions,
} from "./hundred/index";
export {
  classifyByPayout,
  pickLoseCandidate,
  pickWinCandidate,
  noopFanBoDanAdapter,
  setFanBoDanAdapter,
  getFanBoDanAdapter,
  isArcadeTurntableTable,
  splitAreaLiability,
  createTurntableFanBoDanAdapter,
} from "./electronic";
export type {
  ElectronicSpecialKind,
  ElectronicOutcomeMeta,
  ElectronicPayoutSample,
  ClassifyByPayoutOpts,
  PickLoseReason,
  PickLoseResult,
  FanBoDanContext,
  FanBoDanAdapter,
  SplitAreaLiability,
  TurntableFanBoDanPayload,
} from "./electronic";
export {
  hasLiveHuman as hasZjhLiveHuman,
  computeZjhPayouts,
  evaluateZjhShowdown,
  findStrongerRobotUpgrade,
  buildZjhCandidates,
  applyZjhDecision,
  selectZjhControl,
} from "./seat/index";
export type {
  HumanLiability as ZjhHumanLiability,
  ZjhShowdownEval,
  ZjhRobotUpgrade,
  ZjhControlPayload,
} from "./seat/index";
export {
  decideLateWin,
  hasShowdownHuman,
  evaluateHoldemShowdown,
  findHoldemLosePlan,
  buildHoldemLateWinCandidates,
  applyHoldemLateWinDecision,
  selectHoldemLateWin,
  estimateMahjongWinLiability,
  findSelfDrawBreakCard,
  applySelfDrawBreak,
  findMahjongLosePlan,
  buildMahjongLateWinCandidates,
  applyMahjongLateWinDecision,
  selectMahjongLateWin,
} from "./seat-late-win/index";
export type {
  HumanLiability as LateWinHumanLiability,
  HoldemLateWinPayload,
  HoldemLosePlan,
  HoldemShowdownEval,
  MahjongLateWinPayload,
  MahjongLosePlan,
  MahjongWinEstimate,
  MahjongWinTarget,
} from "./seat-late-win/index";
