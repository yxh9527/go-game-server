import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { processRegistrationPayment } from "../../match/src/payments.ts";
import { registrationOpen } from "../../shared/tournament-registration.ts";
import { verifyTournamentCharge } from "../../shared/tournament-payment.ts";
import * as development from "../../cache/match/payments.ts";
import type {
  DevelopmentRegistrationPayments,
  MatchPaymentEntry,
  MatchPaymentAuthority,
  MatchPaymentReceipt,
  MatchRegistrationPlan,
  MatchRegistrationRow,
  MatchRegistrationState,
  MatchRegistrationPaymentContext,
  MatchRegistrationTransaction,
} from "../../match/src/registration-types.ts";

function fixture(payments: MatchPaymentAuthority) {
  const plan: MatchRegistrationPlan = {
    key: "match:7:9:42:1",
    agentId: 7,
    matchId: 9,
    userId: 42,
    gold: 100,
    service: 10,
    total: 110,
    currency: "CNY",
    ticketId: 0,
    ticketCount: 0,
  };
  const entry: MatchPaymentEntry = {
    userId: 42,
    agentId: 7,
    name: "player",
    attempt: 1,
    late: false,
    status: "pending",
    points: 1000,
    createdAt: 0,
    plan,
  };
  const row: MatchRegistrationRow = {
      id: 9,
      agent_id: 7,
      state: 1,
      start_time: 10000,
      refund_service_fee: 0,
    },
    state: MatchRegistrationState = { registrations: { 42: entry } };
  const events: string[] = [];
  let locked = false;
  const transaction: MatchRegistrationTransaction = async (_id, work) => {
    assert.equal(locked, false);
    locked = true;
    try {
      return await work(row, state);
    } finally {
      locked = false;
    }
  };
  const context: MatchRegistrationPaymentContext = {
    registrationTransaction: transaction,
    payments,
    now: () => 0,
    registrationOpen,
    verifyTournamentCharge,
    paymentEntry(current, uid, key) {
      const payment = current.registrations[uid];
      return payment && (!key || payment.plan.key === key) ? payment : undefined;
    },
    notify() {
      events.push(entry.status);
    },
    fail: (status, message) => Object.assign(Error(message), { status }),
  };
  return { context, row, state, entry, plan, events, isLocked: () => locked };
}

test("registration contracts bind the actual development factory and keep unverified financial fields unknown", () => {
  const actual: DevelopmentRegistrationPayments = development;
  assert.equal(typeof actual.createDevMatchPayments, "function");
  const verify = (entry: MatchPaymentEntry, receipt: MatchPaymentReceipt): void => {
    // @ts-expect-error Every attempt keeps a numeric sequence.
    entry.attempt = "2";
    // @ts-expect-error Economic plan values are numeric after the original amount checks.
    entry.plan.total = "110";
    // @ts-expect-error A receipt field remains unknown before economic validation.
    const amount: number = receipt.paidGold;
    // @ts-expect-error Payment entries use the original finite status set.
    entry.status = "settled";
    void amount;
  };
  void verify;
});

test("real payment workflow replacement completes an original in-flight charge then refunds its full original plan after cancellation", async () => {
  const hot = historyFixture([
    fileURLToPath(new URL("../../match/src/payments.ts", import.meta.url)),
  ]);
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    accepted = new Promise<void>((resolve) => {
      started = resolve;
    });
  const calls: { operation: string; plan: MatchRegistrationPlan; includeService?: boolean }[] = [];
  const charge = { key: "match:7:9:42:1", paidGold: 100, paidService: 10, currency: "CNY" };
  const x = fixture({
    async charge(plan) {
      assert.equal(x.isLocked(), false);
      calls.push({ operation: "charge", plan });
      started();
      await gate;
      return charge;
    },
    async refund(plan, includeService) {
      assert.equal(x.isLocked(), false);
      calls.push({ operation: "refund", plan, includeService });
      return { key: plan.key, currency: "CNY", refunded: 110 };
    },
  });
  const registrations = x.state.registrations,
    plan = x.entry.plan;
  try {
    hot.write(0);
    const old: typeof import("../../match/src/payments.ts") = await hot.load(0, 0);
    const pending = old.processRegistrationPayment(9, 42, undefined, x.context);
    await accepted;
    x.row.state = 4;
    x.entry.status = "refund_pending";
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.processRegistrationPayment, next.processRegistrationPayment);
    release();
    const result = await pending;
    assert.equal(result?.status, "refunded");
    assert.equal(x.state.registrations, registrations);
    assert.equal(x.entry.plan, plan);
    assert.equal(x.entry.receipt, charge);
    assert.equal(x.row.refund_service_fee, 1);
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["charge", "refund"],
    );
    assert.ok(calls.every((call) => call.plan.key === plan.key && call.plan.total === 110));
    assert.equal(calls[1].includeService, true);
    assert.deepEqual(x.events, ["refund_pending", "refunded"]);
    assert.equal(
      (await next.processRegistrationPayment(9, 42, plan.key, x.context))?.status,
      "refunded",
    );
    assert.equal(calls.length, 2);
    assert.equal(x.isLocked(), false);
  } finally {
    release();
    hot.close();
  }
});

test("the strict workflow rejects unconfirmed charge and refund values without replacing its plan or accepting a false uncharged receipt", async () => {
  for (const receipt of [
    undefined,
    { key: "wrong", paidGold: 100, paidService: 10, currency: "CNY" },
    { key: "match:7:9:42:1", paidGold: "100", paidService: 10, currency: "CNY" },
    { key: "match:7:9:42:1", paidGold: 100, paidService: 10, currency: "USD" },
  ]) {
    let calls = 0;
    const x = fixture({
      charge: async () => {
        calls++;
        return receipt;
      },
      refund: async () => assert.fail("invalid charge cannot be accepted"),
    });
    const plan = x.entry.plan,
      result = await processRegistrationPayment(9, 42, undefined, x.context);
    assert.equal(result?.status, "pending");
    assert.ok(result?.lastError);
    assert.equal(x.entry.plan, plan);
    assert.equal(x.entry.receipt, undefined);
    assert.equal(calls, 1);
  }
  for (const receipt of [
    {},
    { key: "match:7:9:42:1", currency: "CNY", refunded: 100 },
    { key: "match:7:9:42:1", currency: "CNY", refunded: 0, uncharged: true },
  ]) {
    let calls = 0;
    const x = fixture({
      charge: async () => assert.fail("refund cannot charge again"),
      refund: async () => {
        calls++;
        return receipt;
      },
    });
    const charge = { key: x.plan.key, paidGold: 100, paidService: 10, currency: "CNY" };
    x.row.state = 4;
    x.entry.status = "refund_pending";
    x.entry.receipt = charge;
    const result = await processRegistrationPayment(9, 42, undefined, x.context);
    assert.equal(result?.status, "refund_pending");
    assert.ok(result?.lastError);
    assert.equal(x.entry.receipt, charge);
    assert.equal(x.entry.refund, undefined);
    assert.equal(calls, 1);
  }
});
