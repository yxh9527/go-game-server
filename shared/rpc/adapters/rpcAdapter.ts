import { env } from "../env";
import { createRequire } from "node:module";
import { BusRpcProd } from "../implementations/prod/busRpcProd";
import { CommonRpcProd } from "../implementations/prod/commonRpcProd";
import { GatewayRpcProd } from "../implementations/prod/gatewayRpcProd";
import { LobbyRpcProd } from "../implementations/prod/lobbyRpcProd";
import type {
  AdapterGateway,
  AdapterCommon,
  AdapterLobby,
  AdapterBus,
  RpcServiceMap,
  DevelopmentRpcModules,
} from "../types/rpc-adapter-types";
import type { ModuleTypeName } from "../types/rpcTypes";
const require = createRequire(import.meta.url);

/**
 * 统一 RPC 入口。
 * 业务代码只依赖 adapter，不再直接 new 某个 dev/prod 实现。
 */
export class RpcAdapter {
  declare gatewayService: AdapterGateway;
  declare commonService: AdapterCommon;
  declare lobbyService: AdapterLobby;
  declare busService: AdapterBus;

  constructor() {
    this.initializeServices();
  }

  initializeServices() {
    if (env.isDev) {
      // Node 22 loads synchronous ESM here only in dev. Production can omit cache entirely.
      const { BusRpcDev } =
        require("../../../cache/rpc/busRpcDev") as DevelopmentRpcModules["bus"];
      const { CommonRpcDev } =
        require("../../../cache/rpc/commonRpcDev") as DevelopmentRpcModules["common"];
      const { GatewayRpcDev } =
        require("../../../cache/rpc/gatewayRpcDev") as DevelopmentRpcModules["gateway"];
      const { LobbyRpcDev } =
        require("../../../cache/rpc/lobbyRpcDev") as DevelopmentRpcModules["lobby"];
      this.gatewayService = new GatewayRpcDev();
      this.commonService = new CommonRpcDev();
      this.lobbyService = new LobbyRpcDev();
      this.busService = new BusRpcDev();
      return;
    }
    this.gatewayService = new GatewayRpcProd();
    this.commonService = new CommonRpcProd();
    this.lobbyService = new LobbyRpcProd();
    this.busService = new BusRpcProd();
  }

  get gateway() {
    return this.gatewayService;
  }

  get common() {
    return this.commonService;
  }

  get lobby() {
    return this.lobbyService;
  }

  get bus() {
    return this.busService;
  }

  getService<K extends ModuleTypeName>(moduleType: K): RpcServiceMap[K] {
    switch (moduleType) {
      case "gateway":
        return this.gatewayService as RpcServiceMap[K];
      case "common":
        return this.commonService as RpcServiceMap[K];
      case "lobby":
        return this.lobbyService as RpcServiceMap[K];
      case "bus":
        return this.busService as RpcServiceMap[K];
      default:
        throw new Error(`Unknown rpc module type: ${moduleType}`);
    }
  }
}
