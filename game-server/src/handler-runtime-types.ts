import type { Environment, GameRegistry, ServiceConfig } from "../../shared/types";
import type { WalletSession, AuthorityCapabilities } from "./wallet/types";

/** Capabilities the resident owner already supplies to the handler factory.
 * The original object is retained; this view does not initialize dependencies. */
export interface HandlerRuntime {
  env?: Environment;
  config?: ServiceConfig;
  registry: GameRegistry;
  wallet: HandlerWallet;
  rpc?: { common?: object };
  bus?: object;
  log: { error(...values: unknown[]): void };
  scratchTickets?: ReturnType<
    typeof import("./games/ggl-core/rpc-tickets").createRpcScratchTickets
  >;
}
export interface HandlerWallet extends Partial<Pick<AuthorityCapabilities, "configureLottery">> {
  persist(session: WalletSession): unknown | PromiseLike<unknown>;
}
