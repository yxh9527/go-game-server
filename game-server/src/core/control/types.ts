/** NATURAL / PLAYER_WIN / PLAYER_LOSE; games may send additional mode tags. */
export type ControlMode = "NATURAL" | "PLAYER_WIN" | "PLAYER_LOSE" | string;

export interface ControlCandidate {
  id: string;
  mode: ControlMode;
  /** Player-currency bet total as a decimal string; no float math. */
  betAmount: string;
  /** Player-currency payout total as a decimal string; not net profit. */
  payout: string;
  /** Full game outcome for the selected candidate; never sent to Lottery. */
  payload?: unknown;
}

export interface ControlDecisionRequest {
  requestId: string;
  roundId?: string;
  gameId: number;
  agent: number;
  level: number;
  currencyType?: string;
  userId?: number;
  candidates: readonly ControlCandidate[];
  preferredMode?: ControlMode;
}

export interface ControlDecision {
  mode: ControlMode;
  selectedCandidateId: string;
  maxPayout: string;
  decisionId: string;
  reason: string;
  selectedNetPayoutCny?: string;
  poolAvailableCny?: string;
  candidate: ControlCandidate;
}

export interface ControlAuditRecord {
  requestId: string;
  decisionId: string;
  mode: ControlMode;
  selectedCandidateId: string;
  maxPayout: string;
  reason: string;
  gameId: number;
  agent: number;
  level: number;
  roundId?: string;
  userId?: number;
  currencyType?: string;
  preferredMode?: ControlMode;
  selectedNetPayoutCny?: string;
  poolAvailableCny?: string;
  tableId?: string | number;
  roomId?: number;
  roomType?: number;
  ts: number;
}

/** Wire request for finance("getPoolControlDecision"); payload is stripped. */
export interface PoolControlRpcRequest {
  requestId: string;
  roundId?: string;
  gameId: number;
  agent: number;
  level: number;
  currencyType?: string;
  userId?: number;
  preferredMode?: string;
  candidates: {
    id: string;
    mode: string;
    betAmount: string;
    payout: string;
  }[];
}

export interface PoolControlRpcResponse {
  code?: unknown;
  mode?: unknown;
  selectedCandidateId?: unknown;
  maxPayout?: unknown;
  decisionId?: unknown;
  reason?: unknown;
  selectedNetPayoutCny?: unknown;
  poolAvailableCny?: unknown;
}

export interface PoolControlFinance {
  finance(
    method: "getPoolControlDecision",
    request: PoolControlRpcRequest,
    agent?: number,
  ): Promise<PoolControlRpcResponse | null | undefined>;
}

export interface ControlError extends Error {
  code: string;
  businessCode?: unknown;
}
