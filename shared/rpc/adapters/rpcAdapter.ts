import type { GameRuntime } from "../../types.ts";
import { env } from "../env.ts";
import { createRequire } from "node:module";
import { BusRpcProd } from "../implementations/prod/busRpcProd.ts";
import { CommonRpcProd } from "../implementations/prod/commonRpcProd.ts";
import { GatewayRpcProd } from "../implementations/prod/gatewayRpcProd.ts";
import { LobbyRpcProd } from "../implementations/prod/lobbyRpcProd.ts";
import type {
  AdapterGateway,
  AdapterCommon,
  AdapterLobby,
  AdapterBus,
  RpcServiceMap,
  DevelopmentRpcModules,
  RefreshModuleMap,
  RefreshFacades,
  RefreshMethods,
} from "../types/rpc-adapter-types.ts";
import type { ModuleTypeName } from "../types/rpcTypes.ts";
const require = createRequire(import.meta.url);

// Existing business objects keep their RPC references across hot reloads.
// Replace adapters in place so a previously loaded SQL store cannot survive.
export async function refreshDataAccess(runtime: GameRuntime) {
  const rpc = runtime.rpc as unknown as RefreshFacades | undefined;
  if (runtime.env !== "prod" || !rpc?.lobbyService || !rpc?.commonService) return;
  const load = <K extends keyof RefreshModuleMap>(relative: K): Promise<RefreshModuleMap[K]> => {
    const url = new URL(relative, import.meta.url);
    url.searchParams.set("v", String(runtime.hotVersion || 0));
    return import(url.href) as Promise<RefreshModuleMap[K]>;
  };
  const [lobby, common, gateway] = await Promise.all([
    load("../implementations/prod/lobbyRpcProd.ts"),
    load("../implementations/prod/commonRpcProd.ts"),
    load("../implementations/prod/gatewayRpcProd.ts"),
  ]);
  rpc.lobbyService.store = new lobby.LobbyRpcProd().store;
  const next = new common.CommonRpcProd();
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(next))) {
    if (name !== "constructor")
      (rpc.commonService as Record<string, unknown>)[name] = (next as unknown as RefreshMethods)[
        name
      ].bind(next);
  }
  if (rpc.gatewayService) {
    const nextGateway = new gateway.GatewayRpcProd();
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(nextGateway))) {
      if (name !== "constructor")
        (rpc.gatewayService as Record<string, unknown>)[name] = (
          nextGateway as unknown as RefreshMethods
        )[name].bind(nextGateway);
    }
  }
}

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
        require("../../../cache/rpc/busRpcDev.ts") as DevelopmentRpcModules["bus"];
      const { CommonRpcDev } =
        require("../../../cache/rpc/commonRpcDev.ts") as DevelopmentRpcModules["common"];
      const { GatewayRpcDev } =
        require("../../../cache/rpc/gatewayRpcDev.ts") as DevelopmentRpcModules["gateway"];
      const { LobbyRpcDev } =
        require("../../../cache/rpc/lobbyRpcDev.ts") as DevelopmentRpcModules["lobby"];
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
