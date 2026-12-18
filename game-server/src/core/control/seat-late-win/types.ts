import type { ControlCandidate, ControlDecision, PoolControlFinance } from "../types";

export interface HumanLiability {
  betScore: number;
  payoutScore: number;
}

export interface LateWinDecideInput {
  finance: PoolControlFinance;
  requestId: string;
  roundId?: string;
  gameId: number;
  agent: number;
  level: number;
  currencyType?: string;
  userId?: number;
  natural: ControlCandidate;
  lose?: ControlCandidate | null;
  preferredMode?: "NATURAL";
  tableId?: string | number;
  roomId?: number;
  roomType?: number;
  now?: number;
}

export type LateWinDecision = ControlDecision | null;
