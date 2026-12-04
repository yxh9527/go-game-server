import type { ServiceConfig, Environment } from "../../shared/types";
import type { RpcAdapter } from "../../shared/rpc/index";
import type { RpcWallet } from "../../game-server/src/wallet/types";
import type { HallMatchStore, HallRoomStore } from "./store-types";

/** The service entry supplies these RPC and store instances to the app. */
export interface HallBootConfig extends ServiceConfig {
  client_web?: string;
}
export interface HallBootRuntime {
  config: HallBootConfig;
  env: Environment;
  log: Console;
  rpc: RpcAdapter;
  wallet: RpcWallet;
  matchStore: HallMatchStore;
  roomStore: HallRoomStore;
  store: RpcAdapter["lobby"];
  bus: RpcAdapter["bus"];
  gateway: RpcAdapter["gateway"];
}
export interface HallProxyLogger {
  info?(...values: unknown[]): void;
  error?(...values: unknown[]): void;
}
export interface HallBootError {
  message?: unknown;
}
