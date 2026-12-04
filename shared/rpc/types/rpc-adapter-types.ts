import type { GatewayRpcService } from "./rpcTypes";
import type { GatewayRpcProd } from "../implementations/prod/gatewayRpcProd";
import type { CommonRpcProd } from "../implementations/prod/commonRpcProd";
import type { LobbyRpcProd } from "../implementations/prod/lobbyRpcProd";
import type { BusRpcProd } from "../implementations/prod/busRpcProd";
import type { WalletBalanceResult } from "../../../game-server/src/wallet/types";

/** Both modes supply these original capabilities. Production-only methods
 * stay optional until the caller establishes its runtime/provider mode. */
export type AdapterGateway = GatewayRpcService &
  Partial<Omit<GatewayRpcProd, keyof GatewayRpcService>>;
export type AdapterCommon = {
  getBalance(userId: number, agentId?: number): Promise<number>;
  debit(userId: number | undefined, amount: unknown): WalletBalanceResult;
  credit(userId: number | undefined, amount: unknown): WalletBalanceResult;
} & Partial<Omit<CommonRpcProd, "getBalance" | "debit" | "credit">>;
export type AdapterLobby = Omit<LobbyRpcProd, "store" | "listFinanceGames"> & {
  store: object;
  listFinanceGames?: LobbyRpcProd["listFinanceGames"];
};
export type AdapterBus = Pick<
  BusRpcProd,
  "publish" | "subscribe" | "close" | "getCache" | "setCache" | "gameSessions"
> &
  Partial<Pick<BusRpcProd, "redis" | "cashCarry">>;
export interface RpcServiceMap {
  gateway: AdapterGateway;
  common: AdapterCommon;
  lobby: AdapterLobby;
  bus: AdapterBus;
}
/** Development modules are removed from production packages. This contract
 * describes their original factory shape without importing cache sources. */
export interface DevelopmentRpcModules {
  bus: { BusRpcDev: new () => AdapterBus };
  common: { CommonRpcDev: new () => AdapterCommon };
  gateway: { GatewayRpcDev: new () => AdapterGateway };
  lobby: { LobbyRpcDev: new () => AdapterLobby };
}
