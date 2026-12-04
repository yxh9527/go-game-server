import { getGogameStorageClient } from "../../utils/gogameStorageGrpc.ts";
import { getLotteryClient } from "../../utils/lotteryGrpc.ts";
import type {
  CommonProdOptions,
  ProductionFinanceMethod,
  ProductionFinanceRequest,
  ProductionFinanceResponse,
  ProductionPaymentOperation,
} from "../../types/common-prod-types.ts";
import type {
  FinanceMethod,
  FinanceRequest,
  FinanceResponse,
} from "../../../../game-server/src/wallet/round-types.ts";
import type {
  CashIdentity,
  CashObservation,
  CashRequest,
  CashResponse,
} from "../../../../game-server/src/wallet/authority-types.ts";
import type {
  ScratchDecisionRequest,
  ScratchDecisionResponse,
} from "../../../../game-server/src/games/ggl-core/control-plan.ts";
import type {
  ScratchRpcInput,
  ScratchRpcOperation,
  ScratchRpcResponse,
} from "../../../../game-server/src/games/ggl-core/rpc-ticket-types.ts";

function unavailable(): never {
  throw Object.assign(new Error("Authoritative wallet mutations are not configured"), {
    code: "WALLET_UNAVAILABLE",
  });
}

export function currencyToScore(value: unknown): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw new Error("Invalid authoritative currency balance");
  const score = BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0"));
  if (score > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Balance exceeds safe score range");
  return Number(score);
}

export class CommonRpcProd {
  declare lottery: NonNullable<CommonProdOptions["lottery"]>;

  constructor({ lottery = getLotteryClient }: CommonProdOptions = {}) {
    this.lottery = lottery;
  }
  async matchPayment(operation: ProductionPaymentOperation, plan: unknown, includeService = false) {
    if (!["charge", "refund", "award", "query"].includes(operation))
      throw new Error("Invalid tournament payment operation");
    return (await getGogameStorageClient()).call("matchPayment", {
      operation,
      plan,
      includeService,
    });
  }
  async tournamentTickets(account: unknown) {
    return (await getGogameStorageClient()).call("tournamentTickets", account);
  }
  finance(method: FinanceMethod, request: FinanceRequest, agent?: number): Promise<FinanceResponse>;
  finance(
    method: "getPoolControlDecision",
    request: ScratchDecisionRequest,
    agent?: number,
  ): Promise<ScratchDecisionResponse>;
  async finance(
    method: ProductionFinanceMethod,
    request: ProductionFinanceRequest,
    agent = request.agent,
  ) {
    const allowed = [
      "bet",
      "prePay",
      "renewReservation",
      "settlement",
      "getRoundFinanceState",
      "cancelBet",
      "getPoolControlDecision",
    ];
    if (!allowed.includes(method)) throw new Error("Unsupported finance operation");
    return (await this.lottery(agent))[method](request) as Promise<ProductionFinanceResponse>;
  }
  async scratch(
    operation: ScratchRpcOperation | "history",
    input: ScratchRpcInput,
  ): Promise<ScratchRpcResponse> {
    if (!["state", "search", "allocate", "issue", "reveal", "history"].includes(operation))
      throw new Error("Invalid scratch operation");
    const response = await (
      await this.lottery(input.agent)
    ).scratchAction({ operation, payload: JSON.stringify(input) });
    if (response.code !== 0 || response.success !== true)
      throw Object.assign(
        new Error((response.reason as string) || "Scratch authority rejected request"),
        { code: "SCRATCH_AUTHORITY_REJECTED", businessCode: response.code, status: 503 },
      );
    let result: unknown;
    try {
      result = JSON.parse(response.payload as string);
    } catch {
      throw Object.assign(new Error("Invalid scratch authority payload"), {
        status: 503,
        uncertain: true,
      });
    }
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error("Invalid scratch authority response");
    return result as ScratchRpcResponse;
  }
  async cashRead(account: CashIdentity) {
    return (await getGogameStorageClient()).call<CashObservation>("cashRead", account);
  }
  async cashApply(request: CashRequest) {
    return (await getGogameStorageClient()).call<CashResponse>("cashApply", request);
  }
  async getBalance(userId: unknown, agent?: unknown) {
    const resp = await (await this.lottery(agent)).getBalance({ userId: Number(userId) });
    if (resp.code !== 0)
      throw Object.assign(new Error("Authoritative balance unavailable"), {
        code: resp.code,
        status: 503,
      });
    const balance = currencyToScore(resp.currency);
    if (String(balance) !== String(resp.currencyCent))
      throw new Error("Authoritative balance units disagree");
    return balance;
  }

  debit(_userId: unknown, _amount: unknown) {
    return unavailable();
  }

  credit(_userId: unknown, _amount: unknown) {
    return unavailable();
  }

  async persistScore(userId: unknown, score: unknown) {
    // Never overwrite the authoritative balance with a connection snapshot.
    return unavailable();
  }
}
