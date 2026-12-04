import test from "node:test";
import assert from "node:assert/strict";
import { createAuthoritativeWallet } from "../../../game-server/src/wallet/authoritative.ts";
import type {
  CashCommon,
  CashObservation,
  AuthorityRuntime,
  AuthorityTable,
} from "../../../game-server/src/wallet/authority-types.ts";
import type { WalletSession } from "../../../game-server/src/wallet/types.ts";

test("a callback retaining a completed transaction context cannot stage a later monetary operation", async () => {
  const stored: CashObservation = { balance: 1000, revision: 0, carry: null, ttlMs: 0 };
  let writes = 0,
    release!: () => void,
    late: Promise<void> | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const common: CashCommon = {
    async cashRead() {
      return structuredClone(stored);
    },
    async cashApply(request) {
      writes++;
      for (const step of request.steps) {
        assert.equal(step.kind, "credit");
        stored.balance += step.amount;
      }
      stored.revision++;
      return {
        accounts: request.accounts.map((account) => ({ ...account, ...structuredClone(stored) })),
      };
    },
  };
  const wallet = createAuthoritativeWallet({ common });
  const session: WalletSession = { userId: 42, agentId: 7, currency: "CNY", authenticated: true };
  const runtime: AuthorityRuntime = {
    wallet,
    registry: {
      sessions: new Map<unknown, WalletSession>([[{}, session]]),
      tables: new Map<unknown, AuthorityTable>(),
    },
  };
  await wallet.load(session);
  try {
    const result = await wallet.run(() => {
      wallet.credit(session, 100);
      late = gate.then(() => {
        assert.equal(wallet.managed(), false);
        assert.throws(() => wallet.credit(session, 100), { code: "WALLET_UNAVAILABLE" });
      });
      return { accepted: true };
    }, runtime);
    assert.deepEqual(result, { accepted: true });
    assert.equal(writes, 1);
    assert.equal(session.wallet, 1100);
    release();
    await late;
    assert.equal(writes, 1);
    assert.equal(stored.balance, 1100);
    assert.equal(session.wallet, 1100);
  } finally {
    release();
  }
});
