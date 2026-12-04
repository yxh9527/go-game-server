import type { LotteryTransport } from "./lottery-transport-types.ts";
import type {
  FinanceMethod,
  FinanceRequest,
  FinanceResponse,
} from "../../../game-server/src/wallet/round-types.ts";
import type {
  ScratchDecisionRequest,
  ScratchDecisionResponse,
} from "../../../game-server/src/games/ggl-core/control-plan.ts";

export type ProductionFinanceMethod = FinanceMethod | "getPoolControlDecision";
export type ProductionFinanceRequest = FinanceRequest | ScratchDecisionRequest;
export type ProductionFinanceResponse = FinanceResponse | ScratchDecisionResponse;
export type ProductionPaymentOperation = "charge" | "refund" | "award" | "query";
export interface CommonProdOptions {
  lottery?: (agent: unknown) => Promise<LotteryTransport>;
}
