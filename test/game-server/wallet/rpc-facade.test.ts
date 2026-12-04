import test from "node:test";
import assert from "node:assert/strict";
import { OnlineWallet } from "../../../game-server/src/wallet/OnlineWallet.ts";
import { createRpcWallet } from "../../../game-server/src/wallet/rpcWallet.ts";
import { initRpc, closeRpc, loadEnv } from "../../../shared/rpc/index.ts";
import { isPromiseLike } from "../../../game-server/src/wallet/operations.ts";
import type {
  WalletSession,
  DevelopmentWalletCommon,
} from "../../../game-server/src/wallet/types.ts";

test("online facade reads the live resident RPC binding across initialization and close", async () => {
  await closeRpc();
  loadEnv({ env: "dev" });
  const online = new OnlineWallet(),
    session: WalletSession = { userId: 984201, agentId: 7, currency: "CNY" };
  assert.throws(() => online.load(session), /requires the data-center RPC adapter/);
  try {
    await initRpc({ env: "dev" }, console);
    await online.load(session);
    assert.equal(session.wallet, 1000000);
    const paid = await online.debit(session, 100, { key: "live-binding" });
    assert.ok(paid && paid.ok);
    assert.equal(session.wallet, 999900);
    await online.persist(session);
  } finally {
    await closeRpc();
    loadEnv({ env: "dev" });
  }
  assert.throws(() => online.load(session), /requires the data-center RPC adapter/);
});

test("typed RPC account revisions preserve a confirmed credit against an older balance read", async () => {
  loadEnv({ env: "dev" });
  let release!: (balance: number) => void,
    balance = 1000,
    credits = 0;
  const common: DevelopmentWalletCommon = {
    getBalance: () =>
      new Promise<number>((resolve) => {
        release = resolve;
      }),
    credit(_userId, amount) {
      assert.ok(typeof amount === "number");
      credits++;
      balance += amount;
      return { ok: true, balance };
    },
  };
  const session: WalletSession = { userId: 984202, agentId: 7, currency: "CNY", wallet: 1000 };
  const wallet = createRpcWallet({ common }),
    loading = wallet.load(session);
  const paid = await wallet.credit(session, 200, { key: "credit-before-read" });
  assert.ok(paid && paid.ok);
  release(1000);
  await loading;
  assert.equal(session.wallet, 1200);
  const replacement = createRpcWallet({ common });
  const replay = replacement.credit(session, 200, { key: "credit-before-read" });
  assert.ok(!isPromiseLike(replay));
  assert.ok(replay && replay.ok);
  assert.equal(replay.balance, 1200);
  assert.equal(credits, 1);
  assert.equal(session.wallet, 1200);
});
