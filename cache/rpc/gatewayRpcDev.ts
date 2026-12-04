import { bindDevToken, getUserGold, initUserGold, validateDevToken } from "./sharedState.ts";
import type {
  AuthResult,
  LoginProfile,
  GatewayRpcService,
} from "../../shared/rpc/types/rpcTypes.ts";

export class GatewayRpcDev implements GatewayRpcService {
  async authenticate(token: string, userId: number): Promise<AuthResult> {
    const uid = Number(userId) || 10001;
    const bound = bindDevToken(token, uid);
    if (!bound.ok) {
      return {
        success: false,
        userId: 0,
        isReEnter: false,
        message: "token bound to another user",
      };
    }
    initUserGold(uid);
    return { success: true, userId: uid, isReEnter: bound.isReEnter, message: "dev auth success" };
  }

  async getLoginData(userId: number): Promise<LoginProfile> {
    const uid = Number(userId) || 0;
    initUserGold(uid);
    return {
      userId: uid,
      userName: `dev-${uid}`,
      agentId: 1,
      topAgentId: 1,
      currency: { symbol: "CNY" },
      walletAmount: getUserGold(uid),
    };
  }

  async validateToken(token: string, userId: number): Promise<boolean> {
    return validateDevToken(token, userId);
  }
}
