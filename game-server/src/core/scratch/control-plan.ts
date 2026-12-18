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

/** Reveal-time helper: sample candidates and ask Lottery which plan is affordable.
 * Purchase no longer locks a mask; rpc-tickets uploads these candidates on reveal.
 * Force-lose mirrors B when the pool decision is missing or unusable. */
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
  let response: ScratchDecisionResponse | null | undefined;
  try {
    response = await common.finance("getPoolControlDecision", request, agentId);
  } catch {
    response = null;
  }
  const selected = candidates.find((candidate) => candidate.id === response?.selectedCandidateId);
  if (
    response?.code === 0 &&
    selected &&
    response.decisionId &&
    response.mode === selected.mode &&
    response.maxPayout === scoreToMoney(selected.winAmount)
  ) {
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
  // Pool decision failed or selected an unknown candidate: reveal still
  // completes as PLAYER_LOSE / id=lose (stake is not refunded).
  const lose =
    candidates.find((candidate) => candidate.id === "lose") ||
    candidates.find((candidate) => candidate.mode === "PLAYER_LOSE");
  if (!lose)
    throw new Error("Scratch candidates must include a PLAYER_LOSE plan");
  return Object.freeze({
    roundId,
    gameId: route.number,
    agentId,
    userId,
    level,
    currency,
    decisionId: "scratch-force-lose",
    selected: lose,
    candidates,
  });
}

/** Build reveal candidate payload for Lottery without calling pool control locally. */
export function prepareScratchRevealCandidates(
  ticketRules: ScratchTicketRules,
  config: ScratchDrawConfig,
  faceValue: number,
  serialFull: string,
  options?: ScratchSamplingOptions & { roundIdPrefix?: string },
) {
  const drawn = ticketRules.prepareCandidates(config, faceValue, options?.rng)();
  const prefix = options?.roundIdPrefix || "ggl-reveal-";
  return drawn.map((candidate) =>
    Object.freeze({
      id: candidate.id,
      mode: candidate.mode,
      tickets: Object.freeze([
        Object.freeze({
          roundId: prefix + candidate.id,
          serialFull,
          huMask: candidate.huMask,
          reelVersion: candidate.reelVersion,
        }),
      ]),
    }),
  );
}
