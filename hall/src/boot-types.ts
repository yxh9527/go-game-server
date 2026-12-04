import type { ServiceConfig, Environment } from "../../shared/types.ts";
import type { RpcAdapter } from "../../shared/rpc/index.ts";
import type { RpcWallet } from "../../game-server/src/wallet/types.ts";
import type { HallMatchStore, HallRoomStore } from "./store-types.ts";

/** The resident entry supplies these actual RPC/store instances to each app. */
export interface HallBootConfig extends ServiceConfig {
  client_web?: string;
}
export interface HallBootRuntime {
  config: HallBootConfig;
  env: Environment;
  hotVersion: string | number;
  log: Console;
  rpc: RpcAdapter;
  wallet: RpcWallet;
  matchStore: HallMatchStore;
  roomStore: HallRoomStore;
  store: RpcAdapter["lobby"];
  bus: RpcAdapter["bus"];
  gateway: RpcAdapter["gateway"];
}
export type HallAppExports = Pick<typeof import("./create-app.ts"), "createApp">;
export interface HallProxyLogger {
  info?(...values: unknown[]): void;
  error?(...values: unknown[]): void;
}
export interface HallBootError {
  message?: unknown;
}
