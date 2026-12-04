import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { processTournamentAwards } from "../../match/src/payments.ts";
import { validateTournamentFinalRanks } from "../../shared/tournament-ranking.ts";
import { isTournamentParticipant } from "../../shared/tournament-snapshot.ts";
import type {
  MatchAwardContext,
  MatchAwardRow,
  MatchAwardState,
  MatchAwardTransaction,
  MatchPrize,
} from "../../match/src/award-types.ts";
import type { MatchAwardPlan, MatchPaymentReceipt } from "../../match/src/registration-types.ts";

function fixture() {
  const row: MatchAwardRow = {
    id: 9,
    agent_id: 7,
    state: 3,
    currency: "CNY",
    award_json: JSON.stringify([
      {
        rank: 1,
        items: [
          { kind: "money", amount: 100, currency: "CNY" },
          { kind: "ticket", amount: 2, ticketId: 5, currency: "CNY" },
        ],
      },
    ]),
  };
  const registrations = {
    42: { userId: 42, agentId: 7, status: "winner", rank: 1 },
    43: { userId: 43, agentId: 7, status: "eliminated", rank: 2 },
  };
  const state: MatchAwardState = {
    registrations,
    tables: [{ room_id: 91 }],
    gameServerInstanceId: "original-instance",
  };
  let locked = false;
  const notices: { released: boolean | undefined }[] = [];
  const withMatch: MatchAwardTransaction = async (_id, work) => {
    assert.equal(locked, false);
    locked = true;
    try {
      return await work(row, state);
    } finally {
      locked = false;
    }
  };
  const context: MatchAwardContext = {
    withMatch,
    runtime: {},
    payments: undefined,
    participant: isTournamentParticipant,
    validateTournamentFinalRanks,
    fail: (status, message) => Object.assign(Error(message), { status }),
    notify() {
      notices.push({ released: state.tablesReleased });
    },
  };
  return { row, state, context, registrations, notices, isLocked: () => locked };
}

test("award contracts constrain prize amounts, statuses and unverified receipts", () => {
  const verify = (prize: MatchPrize, receipt: MatchPaymentReceipt): void => {
    // @ts-expect-error Persisted award plans use numeric amounts.
    prize.plan.amount = "100";
    // @ts-expect-error Prize status has the original finite states.
    prize.status = "registered";
    // @ts-expect-error Remote receipt amounts remain unknown until checked.
    const amount: number = receipt.amount;
    void amount;
  };
  void verify;
  assert.equal(typeof processTournamentAwards, "function");
});

test("real award replacement retains original paid prizes after lost notification and cleanup replies without another authority payment", async () => {
  const hot = historyFixture([
      fileURLToPath(new URL("../../match/src/payments.ts", import.meta.url)),
    ]),
    x = fixture();
  let release!: () => void,
    started!: () => void,
    delivery = 0,
    cleanups = 0;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    accepted = new Promise<void>((resolve) => {
      started = resolve;
    });
  const plans: MatchAwardPlan[] = [],
    receipts: MatchPaymentReceipt[] = [],
    summaries: unknown[][] = [];
  x.context.payments = {
    async award(plan) {
      assert.equal(x.isLocked(), false);
      plans.push(plan);
      if (plans.length === 1) {
        started();
        await gate;
      }
      const receipt = {
        key: plan.key,
        amount: plan.amount,
        currency: plan.currency,
        kind: plan.kind,
        ticketId: plan.ticketId,
      };
      receipts.push(receipt);
      return receipt;
    },
  };
  x.context.runtime.tournamentTables = {
    async awards(row, results, owner) {
      assert.equal(x.isLocked(), false);
      assert.equal(row, x.row);
      assert.equal(owner, "original-instance");
      summaries.push(results);
      if (++delivery === 1) throw Error("lost award notification");
      return {};
    },
    async cleanup(row, owner) {
      assert.equal(x.isLocked(), false);
      assert.notEqual(row, x.row);
      assert.equal(owner, "original-instance");
      if (++cleanups === 1) throw Error("lost cleanup reply");
      return { released: true };
    },
  };
  const tables = x.state.tables;
  try {
    hot.write(0);
    const old: typeof import("../../match/src/payments.ts") = await hot.load(0, 0);
    const pending = old.processTournamentAwards(9, x.context);
    const rejected = assert.rejects(pending, /lost award notification/);
    await accepted;
    const prizes = x.state.prizes!,
      originalPlans = prizes.map((prize) => prize.plan);
    assert.equal(prizes[0].status, "pending");
    hot.write(1);
    const next: typeof old = await hot.load(0, 1);
    assert.notEqual(old.processTournamentAwards, next.processTournamentAwards);
    release();
    await rejected;
    assert.equal(x.state.prizes, prizes);
    assert.deepEqual(
      prizes.map((prize) => prize.status),
      ["paid", "paid"],
    );
    assert.equal(prizes[0].receipt, receipts[0]);
    assert.equal(x.state.awardsNotified, undefined);
    await assert.rejects(next.processTournamentAwards(9, x.context), /lost cleanup reply/);
    assert.equal(x.state.awardsNotified, true);
    assert.equal(x.state.awardsDeliveryVersion, 2);
    assert.equal(x.state.tables, tables);
    assert.equal(x.state.tablesReleased, undefined);
    await old.processTournamentAwards(9, x.context);
    await next.processTournamentAwards(9, x.context);
    assert.equal(plans.length, 2);
    assert.equal(delivery, 2);
    assert.equal(cleanups, 2);
    assert.equal(x.state.prizes, prizes);
    assert.ok(prizes.every((prize, index) => prize.plan === originalPlans[index]));
    assert.deepEqual(
      plans.map((plan) => plan.key),
      ["match:7:9:award:42:0", "match:7:9:award:42:1"],
    );
    assert.deepEqual(summaries[0], summaries[1]);
    assert.deepEqual(summaries[1], [
      { uid: 42, rank: 1, award: 100, ticketNum: 2 },
      { uid: 43, rank: 2, award: 0, ticketNum: 0 },
    ]);
    assert.equal(x.state.registrations, x.registrations);
    assert.equal(x.state.tablesReleased, true);
    assert.deepEqual(x.state.tables, []);
    assert.equal(x.state.awardsPending, false);
    assert.deepEqual(x.notices, [{ released: true }]);
  } finally {
    release();
    hot.close();
  }
});

test("invalid final ranks stop before creating prize plans and mismatched award receipts remain pending without cleanup", async () => {
  const invalid = fixture();
  invalid.registrations[43].rank = 1;
  let calls = 0;
  invalid.context.payments = {
    award: async () => {
      calls++;
      return {};
    },
  };
  await assert.rejects(processTournamentAwards(9, invalid.context), /unique/);
  assert.equal(invalid.state.prizes, undefined);
  assert.equal(calls, 0);
  for (const receipt of [
    undefined,
    {},
    { key: "match:7:9:award:42:0", amount: "100", currency: "CNY" },
    { key: "match:7:9:award:42:0", amount: 100, currency: "USD" },
    { key: "match:7:9:award:42:1", amount: 2, currency: "CNY", kind: "ticket", ticketId: 99 },
  ]) {
    const x = fixture();
    x.context.payments = { award: async () => receipt };
    x.context.runtime.tournamentTables = {
      awards: async () => assert.fail("unconfirmed awards cannot notify"),
      cleanup: async () => assert.fail("unconfirmed awards cannot release tables"),
    };
    await processTournamentAwards(9, x.context);
    assert.equal(x.state.awardsPending, true);
    assert.ok(
      x.state.prizes?.every(
        (prize) => prize.status === "pending" && prize.lastError && prize.receipt === undefined,
      ),
    );
    assert.equal(x.state.tablesReleased, undefined);
  }
});

test("award processing retains its bounded batch and never reconstructs plans for already paid prizes", async () => {
  const x = fixture(),
    calls: MatchAwardPlan[] = [];
  x.row.award_json = JSON.stringify([
    {
      rank: 1,
      items: Array.from({ length: 33 }, (_, index) => ({
        kind: "money",
        currency: "CNY",
        amount: index + 1,
      })),
    },
  ]);
  x.context.payments = {
    async award(plan) {
      calls.push(plan);
      assert.equal(x.isLocked(), false);
      return { key: plan.key, currency: plan.currency, amount: plan.amount };
    },
  };
  await processTournamentAwards(9, x.context);
  assert.equal(calls.length, 32);
  assert.equal(x.state.awardsPending, true);
  const prizes = x.state.prizes!,
    plans = prizes.map((prize) => prize.plan);
  x.row.award_json = "invalid changed template";
  await processTournamentAwards(9, x.context);
  assert.equal(calls.length, 33);
  assert.equal(x.state.prizes, prizes);
  assert.equal(x.state.awardsPending, false);
  assert.ok(prizes.every((prize, index) => prize.status === "paid" && prize.plan === plans[index]));
  await processTournamentAwards(9, x.context);
  assert.equal(calls.length, 33);
});
