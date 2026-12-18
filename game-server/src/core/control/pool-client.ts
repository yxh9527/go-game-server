import type {
  ControlCandidate,
  ControlDecision,
  ControlDecisionRequest,
  ControlError,
  PoolControlFinance,
  PoolControlRpcRequest,
  PoolControlRpcResponse,
} from "./types";

function fail(message: string, code: string, extra?: object): never {
  throw Object.assign(new Error(message), { code, ...extra }) as ControlError;
}

function asOptionalString(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function toRpcRequest(request: ControlDecisionRequest): PoolControlRpcRequest {
  const body: PoolControlRpcRequest = {
    requestId: request.requestId,
    gameId: request.gameId,
    agent: request.agent,
    level: request.level,
    candidates: request.candidates.map((candidate) => ({
      id: candidate.id,
      mode: candidate.mode,
      betAmount: candidate.betAmount,
      payout: candidate.payout,
    })),
  };
  if (request.roundId != null) body.roundId = request.roundId;
  if (request.currencyType != null) body.currencyType = request.currencyType;
  if (request.userId != null) body.userId = request.userId;
  if (request.preferredMode != null) body.preferredMode = request.preferredMode;
  return body;
}

function mapDecision(
  response: PoolControlRpcResponse,
  candidates: readonly ControlCandidate[],
): ControlDecision {
  if (response.code !== 0) {
    fail("Pool control decision rejected", "POOL_CONTROL_REJECTED", {
      businessCode: response.code,
    });
  }
  const selectedCandidateId = asOptionalString(response.selectedCandidateId);
  const decisionId = asOptionalString(response.decisionId);
  const mode = asOptionalString(response.mode);
  const maxPayout = asOptionalString(response.maxPayout);
  if (!selectedCandidateId || !decisionId || mode == null || maxPayout == null) {
    fail("Pool control response missing required fields", "POOL_CONTROL_INVALID");
  }
  const candidate = candidates.find((item) => item.id === selectedCandidateId);
  if (!candidate) {
    fail("Pool control selected an unknown candidate", "POOL_CONTROL_UNKNOWN_CANDIDATE");
  }
  if (mode !== candidate.mode || maxPayout !== candidate.payout) {
    fail("Pool control did not confirm the selected candidate", "POOL_CONTROL_MISMATCH");
  }
  const reason = asOptionalString(response.reason) || "OK";
  return {
    mode,
    selectedCandidateId,
    maxPayout,
    decisionId,
    reason,
    selectedNetPayoutCny: asOptionalString(response.selectedNetPayoutCny),
    poolAvailableCny: asOptionalString(response.poolAvailableCny),
    candidate,
  };
}

/** Call Lottery GetPoolControlDecision and reattach the chosen candidate payload. */
export async function decidePoolControl(
  deps: { finance: PoolControlFinance },
  request: ControlDecisionRequest,
): Promise<ControlDecision> {
  const rpcRequest = toRpcRequest(request);
  let response: PoolControlRpcResponse | null | undefined;
  try {
    response = await deps.finance.finance(
      "getPoolControlDecision",
      rpcRequest,
      request.agent,
    );
  } catch (error) {
    const err = error as { code?: unknown; message?: unknown };
    if (typeof err?.code === "string" || typeof err?.code === "number") throw error;
    fail(String(err?.message || "Pool control RPC failed"), "POOL_CONTROL_RPC_FAILED");
  }
  if (response == null || typeof response !== "object") {
    fail("Pool control returned an empty response", "POOL_CONTROL_EMPTY");
  }
  return mapDecision(response, request.candidates);
}

export function createPoolControlClient(deps: { finance: PoolControlFinance }) {
  return {
    decide(request: ControlDecisionRequest) {
      return decidePoolControl(deps, request);
    },
  };
}
