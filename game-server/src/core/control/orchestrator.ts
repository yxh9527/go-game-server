import { appendControlAudit } from "./audit";
import { decidePoolControl } from "./pool-client";
import type {
  ControlDecision,
  ControlDecisionRequest,
  ControlError,
  PoolControlFinance,
} from "./types";

export interface ControlOrchestratorDeps {
  finance: PoolControlFinance;
}

export interface SelectControlCandidateInput extends ControlDecisionRequest {
  tableId?: string | number;
  roomId?: number;
  roomType?: number;
  now?: number;
}

function fail(message: string, code: string): never {
  throw Object.assign(new Error(message), { code }) as ControlError;
}

/**
 * Read-only pool-control orchestration: validate → decide → audit → return.
 * Does not mutate game state, PrePay, or broadcast; callers apply candidate.payload.
 */
export async function selectControlCandidate(
  deps: ControlOrchestratorDeps,
  input: SelectControlCandidateInput,
): Promise<ControlDecision> {
  if (!input.candidates?.length) {
    fail("Pool control requires at least one candidate", "POOL_CONTROL_NO_CANDIDATE");
  }
  const {
    tableId,
    roomId,
    roomType,
    now = Date.now(),
    ...request
  } = input;
  const decision = await decidePoolControl(deps, request);
  appendControlAudit({
    requestId: request.requestId,
    decisionId: decision.decisionId,
    mode: decision.mode,
    selectedCandidateId: decision.selectedCandidateId,
    maxPayout: decision.maxPayout,
    reason: decision.reason,
    gameId: request.gameId,
    agent: request.agent,
    level: request.level,
    roundId: request.roundId,
    userId: request.userId,
    currencyType: request.currencyType,
    preferredMode: request.preferredMode,
    selectedNetPayoutCny: decision.selectedNetPayoutCny,
    poolAvailableCny: decision.poolAvailableCny,
    tableId,
    roomId,
    roomType,
    ts: now,
  });
  return decision;
}
