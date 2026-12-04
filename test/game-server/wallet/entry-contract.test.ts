import test from "node:test";
import assert from "node:assert/strict";
import {
  walletOf,
  debit,
  walletSucceeded,
  walletRejected,
  walletBalance,
} from "../../../game-server/src/wallet/index.ts";
import { isPromiseLike } from "../../../game-server/src/wallet/operations.ts";
import type { WalletSession, WalletMetadata } from "../../../game-server/src/wallet/types.ts";

test("wallet entry preserves an asynchronous result until its original provider confirms it", async () => {
  const session: WalletSession = { userId: 42, wallet: 1000 };
  let release!: () => void,
    calls = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = {
    async debit(_session: WalletSession, amount: number) {
      calls++;
      await gate;
      return { ok: true, balance: 1000 - amount };
    },
  };
  const result = debit(session, 100, { wallet: provider });
  try {
    assert.ok(isPromiseLike(result));
    assert.equal(walletSucceeded(result), false);
    assert.equal(walletRejected(result), false);
    assert.equal(walletBalance(result), undefined);
    release();
    const confirmed = await result;
    assert.equal(walletSucceeded(confirmed), true);
    assert.equal(walletBalance(confirmed), 900);
    assert.equal(calls, 1);
  } finally {
    release();
  }
});

test("wallet entry retains provider lookup and table metadata precedence", () => {
  const table = {},
    ioTable = {},
    lotteryTable = {},
    session: WalletSession = { userId: 42, wallet: 1000 };
  const metadata: (WalletMetadata | undefined)[] = [];
  const provider = {
    debit(_session: WalletSession, _amount: number, meta?: WalletMetadata) {
      metadata.push(meta);
      return { ok: true, balance: 1000 };
    },
  };
  assert.equal(walletOf({ wallet: provider }), provider);
  assert.equal(walletOf({ runtime: { wallet: provider } }), provider);
  assert.equal(walletOf({ io: { wallet: provider } }), provider);
  const operation = {};
  debit(
    session,
    10,
    { wallet: provider, table, io: { table: ioTable }, lotteryTable },
    { operation, table: lotteryTable },
  );
  debit(session, 10, { io: { wallet: provider, table: ioTable }, lotteryTable });
  debit(session, 10, { runtime: { wallet: provider }, lotteryTable });
  assert.equal(metadata[0]?.table, table);
  assert.equal(metadata[0]?.operation, operation);
  assert.equal(metadata[1]?.table, ioTable);
  assert.equal(metadata[2]?.table, lotteryTable);
  assert.equal(walletRejected({ ok: false }), true);
  assert.equal(walletSucceeded(undefined), false);
});
