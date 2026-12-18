import test from "node:test";
import assert from "node:assert/strict";
import {
  selectControlCandidate,
  setControlAuditSink,
  type ControlAuditRecord,
  type ControlCandidate,
  type PoolControlFinance,
  type PoolControlRpcRequest,
} from "../../../game-server/src/core/control/index";

const candidates: ControlCandidate[] = [
  {
    id: "win",
    mode: "PLAYER_WIN",
    betAmount: "100.00",
    payout: "195.00",
    payload: { point: "player", cards: ["As", "Kd"] },
  },
  {
    id: "natural",
    mode: "NATURAL",
    betAmount: "100.00",
    payout: "100.00",
    payload: { point: "tie", cards: ["As", "Ah"] },
  },
  {
    id: "lose",
    mode: "PLAYER_LOSE",
    betAmount: "100.00",
    payout: "0.00",
    payload: { point: "banker", cards: ["2c", "3d"] },
  },
];

function financeSelecting(id: string): PoolControlFinance {
  return {
    async finance(method, request, agent) {
      assert.equal(method, "getPoolControlDecision");
      assert.equal(agent, 7);
      const chosen = request.candidates.find((c) => c.id === id);
      assert.ok(chosen);
      assert.equal(
        "payload" in (request.candidates[0] as object),
        false,
        "RPC candidates must not carry payload",
      );
      return {
        code: 0,
        mode: chosen.mode,
        selectedCandidateId: chosen.id,
        maxPayout: chosen.payout,
        decisionId: "decision-" + chosen.id,
        reason: "POOL_TIGHT_FALLBACK_LOSE",
        selectedNetPayoutCny: "0.00",
        poolAvailableCny: "12.34",
      };
    },
  };
}

test("orchestrator returns the finance-selected candidate payload and audits it", async () => {
  const audits: ControlAuditRecord[] = [];
  setControlAuditSink((record) => {
    audits.push(record);
  });
  try {
    const decision = await selectControlCandidate(
      { finance: financeSelecting("lose") },
      {
        requestId: "req-1",
        roundId: "round-9",
        gameId: 91001,
        agent: 7,
        level: 1,
        currencyType: "CNY",
        userId: 42,
        candidates,
        preferredMode: "NATURAL",
        roomId: 1001,
        tableId: "t-1001",
        now: 1_700_000_000_000,
      },
    );
    assert.equal(decision.selectedCandidateId, "lose");
    assert.equal(decision.mode, "PLAYER_LOSE");
    assert.equal(decision.maxPayout, "0.00");
    assert.equal(decision.decisionId, "decision-lose");
    assert.equal(decision.reason, "POOL_TIGHT_FALLBACK_LOSE");
    assert.deepEqual(decision.candidate.payload, { point: "banker", cards: ["2c", "3d"] });
    assert.equal(decision.candidate, candidates.find((c) => c.id === "lose"));
    assert.equal(audits.length, 1);
    assert.equal(audits[0].decisionId, "decision-lose");
    assert.equal(audits[0].selectedCandidateId, "lose");
    assert.equal(audits[0].roomId, 1001);
    assert.equal(audits[0].tableId, "t-1001");
    assert.equal(audits[0].ts, 1_700_000_000_000);
  } finally {
    setControlAuditSink(null);
  }
});

test("orchestrator propagates finance failures without falling back to NATURAL", async () => {
  const audits: ControlAuditRecord[] = [];
  setControlAuditSink((record) => {
    audits.push(record);
  });
  const finance: PoolControlFinance = {
    async finance() {
      throw Object.assign(new Error("lottery unavailable"), { code: "LOTTERY_UNAVAILABLE" });
    },
  };
  try {
    await assert.rejects(
      () =>
        selectControlCandidate(
          { finance },
          {
            requestId: "req-2",
            gameId: 91001,
            agent: 7,
            level: 1,
            candidates,
          },
        ),
      (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, "LOTTERY_UNAVAILABLE");
        return true;
      },
    );
    assert.equal(audits.length, 0);
  } finally {
    setControlAuditSink(null);
  }
});

test("orchestrator rejects an empty candidate list before calling finance", async () => {
  let called = false;
  const finance: PoolControlFinance = {
    async finance(_method: "getPoolControlDecision", _request: PoolControlRpcRequest) {
      called = true;
      return { code: 0 };
    },
  };
  await assert.rejects(
    () =>
      selectControlCandidate(
        { finance },
        {
          requestId: "req-3",
          gameId: 91001,
          agent: 7,
          level: 1,
          candidates: [],
        },
      ),
    (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, "POOL_CONTROL_NO_CANDIDATE");
      return true;
    },
  );
  assert.equal(called, false);
});
