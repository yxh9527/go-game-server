import type { LocalWallet } from "../../cache/wallet/LocalWallet.ts";
import type { WalletAdapter } from "../../game-server/src/wallet/WalletAdapter.ts";

/** Fault injection may replace local mutations with delayed/rejected adapter
 * results; test doubles need the full adapter result contract. */
export type FaultWallet = Omit<LocalWallet, "debit" | "credit"> &
  Pick<WalletAdapter, "debit" | "credit">;
