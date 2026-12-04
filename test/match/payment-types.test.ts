import assert from "node:assert/strict";
import test from "node:test";
import { createMatchPayments } from "../../match/src/payments";
import {
  verifyTournamentCharge,
  tournamentPaymentMode,
  ticketRateFraction,
} from "../../shared/tournament-payment";
import type {
  TournamentPaymentAuthority,
  TournamentPaymentOperation,
  TournamentPaymentPlan,
} from "../../shared/tournament-payment-types";
import type { TournamentDedupState } from "../../shared/tournament-dedup-types";
import type { GameRuntime } from "../../shared/types";
import { createTournamentIdempotency, TOURNAMENT_DEDUP_TTL_MS } from "../../shared/tournament-idempotency";

for (const [operation, status, field] of [
  ["charge", "charged", "receipt"],
  ["refund", "refunded", "refund"],
  ["award", "paid", "receipt"],
] as const) {
  test(
    operation +
      ": an original lost payment reply confirms the same plan without a second money request",
    async () => {
      let release!: () => void, notify!: () => void;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        started = new Promise<void>((resolve) => {
          notify = resolve;
        });
      const calls: {
          operation: TournamentPaymentOperation;
          plan: TournamentPaymentPlan;
          includeService?: boolean;
        }[] = [],
        plan = { key: "original-" + operation, agentId: 7, userId: 42 };
      const receipt = { key: plan.key, confirmed: true },
        state = { status, [field]: receipt },
        error = Object.assign(Error("original lost acknowledgement"), { status: 503 });
      const authority: TournamentPaymentAuthority = {
        async matchPayment(name, input, includeService) {
          calls.push({ operation: name, plan: input, includeService });
          if (name === "query") return state;
          notify();
          await gate;
          throw error;
        },
      };
      try {
        const first = createMatchPayments(authority);
        const pending = first[operation](plan);
        await started;
        const current = createMatchPayments(authority);
        assert.ok(Object.isFrozen(current));
        assert.equal(await current.query(plan), state);
        release();
        assert.equal(await pending, receipt);
        assert.deepEqual(
          calls.map((call) => call.operation),
          [operation, "query", "query"],
        );
        assert.ok(calls.every((call) => call.plan === plan));
        assert.equal(calls[0].includeService, operation === "refund");
        assert.equal(calls[1].includeService, undefined);
        assert.equal(calls[2].includeService, undefined);
      } finally {
        release?.();
      }
    },
  );
}

test("unconfirmed or failed payment queries rethrow the original error and business rejection does not query", async () => {
  for (const status of [409, 503])
    for (const queryResult of ["wrong-status", "query-fails"]) {
      const calls: TournamentPaymentOperation[] = [],
        error = Object.assign(Error("original payment error"), { status });
      const authority: TournamentPaymentAuthority = {
        async matchPayment(operation) {
          calls.push(operation);
          if (operation === "query") {
            if (queryResult === "query-fails") throw Error("query failed");
            return { status: "prepared" };
          }
          throw error;
        },
      };
      await assert.rejects(
        createMatchPayments(authority).charge({ key: "original" }),
        (caught) => caught === error,
      );
      assert.deepEqual(calls, status === 503 ? ["charge", "query"] : ["charge"]);
    }
});

test("independent dedup clients share original timer, pending task and fixed completion expiry without changing payment ownership", async () => {
  let at = 1000,
    release!: (value: { completed: number }) => void,
    calls = 0;
  const financialOwner = new Map([["original-payment", { charged: true }]]);
  const runtime: GameRuntime & { tournamentIdempotency?: TournamentDedupState } = {
    clock: () => at,
    tournamentPayments: financialOwner,
  };
  const gate = new Promise<{ completed: number }>((resolve) => {
    release = resolve;
  });
  try {
    const first = createTournamentIdempotency(runtime);
    const pending = first.run("original-request", () => {
      calls++;
      return gate;
    });
    await Promise.resolve();
    const state = runtime.tournamentIdempotency!,
      timer = state.timer,
      entries = state.entries,
      tasks = state.pending,
      task = tasks.get("original-request");
    at += TOURNAMENT_DEDUP_TTL_MS * 2;
    const current = createTournamentIdempotency(runtime);
    const duplicate = current.run("original-request", () => {
      calls++;
      return { completed: 99 };
    });
    assert.equal(state.timer, timer);
    assert.equal(state.entries, entries);
    assert.equal(state.pending, tasks);
    assert.equal(tasks.get("original-request"), task);
    assert.equal(calls, 1);
    release({ completed: 1 });
    const [a, b] = await Promise.all([pending, duplicate]);
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    a.completed = 99;
    const expiry = entries.get("original-request")!.expiresAt;
    assert.equal(expiry, at + TOURNAMENT_DEDUP_TTL_MS);
    at = expiry - 1;
    assert.deepEqual(await current.run("original-request", () => ({ completed: 88 })), {
      completed: 1,
    });
    assert.equal(entries.get("original-request")!.expiresAt, expiry);
    at = expiry;
    current.sweep();
    assert.equal(entries.size, 0);
    assert.equal(tasks.size, 0);
    assert.equal(financialOwner.size, 1);
    assert.equal(runtime.tournamentPayments, financialOwner);
    assert.deepEqual(
      await current.run("original-request", () => {
        calls++;
        return { completed: 2 };
      }),
      { completed: 2 },
    );
    assert.equal(calls, 2);
  } finally {
    release?.({ completed: 1 });
    if (runtime.tournamentIdempotency?.timer) clearInterval(runtime.tournamentIdempotency.timer);
  }
});

test("typed ticket-mode projection preserves original plan and extra fields while receipt validation rejects unchecked money values", () => {
  const extra = { original: true },
    plan = {
      key: "ticket-plan",
      gold: 100,
      service: 10,
      total: 110,
      currency: "CNY",
      ticketId: 5,
      ticketCount: 1,
      ticketOnly: true,
      ticketCredit: true,
      extra,
    };
  const selected = tournamentPaymentMode(plan, { allow_ticket_pay: 0 }, 1);
  assert.equal(selected.extra, extra);
  assert.equal(selected.ticketOnly, undefined);
  assert.equal(selected.ticketCredit, undefined);
  assert.equal(plan.ticketOnly, true);
  assert.equal(plan.ticketCredit, true);
  const receipt = {
    key: plan.key,
    currency: "CNY",
    paidGold: 100,
    paidService: 10,
    paidTicketCount: 1,
    ticketId: 5,
  };
  assert.deepEqual(verifyTournamentCharge(selected, receipt), { cash: 110, tickets: 1 });
  for (const patch of [
    { paidGold: "100" },
    { paidService: 10.5 },
    { currency: "USD" },
    { paidTicketCount: "1" },
    { ticketId: "5" },
    { key: "foreign" },
  ])
    assert.throws(() => verifyTournamentCharge(selected, { ...receipt, ...patch }));
  assert.deepEqual(ticketRateFraction("0.125"), { units: 125n, scale: 1000n });
  assert.deepEqual(ticketRateFraction("0.00000001"), { units: 1n, scale: 100000000n });
});
