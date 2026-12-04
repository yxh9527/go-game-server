import type {
  WalletSession,
  WalletMetadata,
  WalletResult,
  WalletOptions,
  WalletRpc,
  RpcWallet,
  RpcServiceModule,
} from "./types";
import { WalletAdapter } from "./WalletAdapter";
import { createRpcWallet } from "./rpcWallet";
const services: RpcServiceModule = await import("../../../shared/rpc/index");

export class OnlineWallet extends WalletAdapter {
  declare rpc: WalletRpc | undefined;

  constructor(options: WalletOptions & { rpc?: WalletRpc } = {}) {
    super(options);
    this.rpc = options.rpc;
  }

  get mode() {
    return "online";
  }

  #adapter(): RpcWallet {
    const rpc = this.rpc || services.rpcService;
    if (!rpc?.common) throw new Error("Online wallet requires the data-center RPC adapter");
    return createRpcWallet(rpc);
  }
  load(session: WalletSession): Promise<WalletSession> {
    return this.#adapter().load(session);
  }
  debit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void> {
    return this.#adapter().debit(session, amount, meta);
  }
  credit(
    session: WalletSession,
    amount: unknown,
    meta?: WalletMetadata,
  ): WalletResult | void | PromiseLike<WalletResult | void> {
    return this.#adapter().credit(session, amount, meta);
  }
  persist(session: WalletSession): Promise<void> {
    return this.#adapter().persist(session);
  }
}
