import test from "node:test";
import assert from "node:assert/strict";
import { applyCredit, applyDebit } from "../../../game-server/src/wallet/WalletAdapter.ts";
import { walletOperation, isPromiseLike } from "../../../game-server/src/wallet/operations.ts";
import type { WalletSession, WalletBalanceResult } from "../../../game-server/src/wallet/types.ts";

test("an original asynchronous receipt remains asynchronous for a later synchronous fallback", async () => {
  const owner = {},
    operation = {},
    session: WalletSession = { userId: 1, agentId: 7, currency: "CNY", wallet: 1000 };
  let release!: () => void,
    calls = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = walletOperation(
    owner,
    session,
    100,
    "debit",
    { operation },
    async (): Promise<WalletBalanceResult> => {
      calls++;
      session.wallet = 900;
      await gate;
      return { ok: true, balance: 900 };
    },
  );
  const second = walletOperation(
    owner,
    session,
    100,
    "debit",
    { operation },
    (): WalletBalanceResult => {
      assert.fail("a pending operation must not invoke a replacement fallback");
    },
  );
  try {
    assert.ok(isPromiseLike(second));
    // An unrelated confirmed mutation must survive replay of the receipt.
    session.wallet = 800;
    assert.throws(
      () => walletOperation(owner, session, 101, "debit", { operation }, () => ({ ok: true })),
      /amount changed/,
    );
    release();
    assert.deepEqual(await first, { ok: true, balance: 900 });
    assert.deepEqual(await second, { ok: true, balance: 800 });
    assert.equal(calls, 1);
    assert.equal(session.wallet, 800);
  } finally {
    release();
  }
});

test("wallet primitives reject invalid external amounts before changing account balance", () => {
  const session: WalletSession = { userId: 1, wallet: 500 };
  for (const amount of ["100", null, undefined, -1, 1.5, NaN, Infinity, 100n, Symbol("amount")]) {
    assert.throws(() => applyDebit(session, amount), /Invalid wallet amount/);
    assert.throws(() => applyCredit(session, amount), /Invalid wallet amount/);
    assert.equal(session.wallet, 500);
  }
  assert.deepEqual(applyDebit(session, 501), { ok: false, balance: 500 });
  assert.deepEqual(applyDebit(session, 100), { ok: true, balance: 400 });
  assert.deepEqual(applyCredit(session, 50), { ok: true, balance: 450 });
});
