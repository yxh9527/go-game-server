import type { LotteryTransport } from "./lottery-transport-types";
import type {
  FinanceMethod,
  FinanceRequest,
  FinanceResponse,
} from "../../../game-server/src/wallet/types";
import type {
  ScratchDecisionRequest,
  ScratchDecisionResponse,
} from "../../../game-server/src/core/scratch/control-plan";

export type ProductionFinanceMethod = FinanceMethod | "getPoolControlDecision";
export type ProductionFinanceRequest = FinanceRequest | ScratchDecisionRequest;
export type ProductionFinanceResponse = FinanceResponse | ScratchDecisionResponse;
export type ProductionPaymentOperation = "charge" | "refund" | "award" | "query";
export interface CommonProdOptions {
  lottery?: (agent: unknown) => Promise<LotteryTransport>;
}
