import { addUserGold, getUserGold, initUserGold } from "./sharedState.ts";
import type {
  DevelopmentWalletCommon,
  WalletBalanceResult,
} from "../../game-server/src/wallet/types.ts";

export class CommonRpcDev implements DevelopmentWalletCommon {
  async getBalance(userId: number): Promise<number> {
    return getUserGold(userId);
  }

  debit(userId: number | undefined, amount: unknown): WalletBalanceResult {
    initUserGold(userId);
    return addUserGold(userId, -Math.abs(Number(amount) || 0));
  }

  credit(userId: number | undefined, amount: unknown): WalletBalanceResult {
    initUserGold(userId);
    return addUserGold(userId, Math.abs(Number(amount) || 0));
  }
}
