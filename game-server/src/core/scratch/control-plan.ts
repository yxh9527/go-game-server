import { randomUUID } from "node:crypto";
import type { ScratchCandidateId, ScratchCandidateMode, ScratchDrawConfig, ScratchTicketRules } from "./ticket-rules";
import { scoreToMoney } from "../../wallet/money-format";
import type { ReelRandom } from "../slots/reels";

export interface ScratchSamplingOptions {
  rng?: ReelRandom;
}
export interface ScratchPlanInput {
  route: { number: number };
  agentId: number;
  userId: number;
  currency: string;
  level: number;
  config: ScratchDrawConfig;
  ticketRules: ScratchTicketRules;
  faceValue: number;
  roundId?: string;
}
export interface ScratchDecisionRequest {
  requestId: string;
  roundId: string;
  gameId: number;
  agent: number;
  userId: number;
  level: number;
  currencyType: string;
  candidates: {
    id: ScratchCandidateId;
    mode: ScratchCandidateMode;
    betAmount: string;
    payout: string;
  }[];
}
export interface ScratchDecisionResponse {
  code?: unknown;
  selectedCandidateId?: unknown;
  decisionId?: unknown;
  mode?: unknown;
  maxPayout?: unknown;
}
export interface ScratchPlanFinance {
  finance(
    method: "getPoolControlDecision",
    request: ScratchDecisionRequest,
    agent: number,
  ): Promise<ScratchDecisionResponse | null | undefined>;
}

export async function selectScratchPlan(
  common: ScratchPlanFinance,
  {
    route,
    agentId,
    userId,
    currency,
    level,
    config,
    ticketRules,
    faceValue,
    roundId = "ggl-" + randomUUID(),
  }: ScratchPlanInput,
  options?: ScratchSamplingOptions,
) {
  if (
    !Number.isSafeInteger(route?.number) ||
    !Number.isInteger(agentId) ||
    agentId < 0 ||
    !Number.isInteger(userId) ||
    userId <= 0 ||
    !Number.isInteger(level) ||
    level < 0
  )
    throw new Error("Trusted scratch finance routing is required");
  const candidates = ticketRules.prepareCandidates(config, faceValue, options?.rng)(),
    request = {
      requestId: randomUUID(),
      roundId,
      gameId: route.number,
      agent: agentId,
      userId,
      level,
      currencyType: currency,
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        mode: candidate.mode,
        betAmount: scoreToMoney(faceValue),
        payout: scoreToMoney(candidate.winAmount),
      })),
    };
  const response = await common.finance("getPoolControlDecision", request, agentId);
  const selected = candidates.find((candidate) => candidate.id === response?.selectedCandidateId);
  if (
    response?.code !== 0 ||
    !selected ||
    !response.decisionId ||
    response.mode !== selected.mode ||
    response.maxPayout !== scoreToMoney(selected.winAmount)
  )
    throw new Error("Pool control did not confirm a valid generated scratch candidate");
  // This is a read-only decision, not ownership, a reservation or a payout.
  // Issuance must persist precisely this result before a paid ticket is shown.
  return Object.freeze({
    roundId,
    gameId: route.number,
    agentId,
    userId,
    level,
    currency,
    decisionId: response.decisionId,
    selected,
    candidates,
  });
}
