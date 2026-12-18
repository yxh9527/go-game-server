import test from "node:test";
import assert from "node:assert/strict";
import { selectScratchPlan } from "../../../game-server/src/core/scratch/control-plan";
import mj from "../../../game-server/src/games/ggl-mjhl/config";
import mjRules from "../../../game-server/src/games/ggl-mjhl/rules";

const planInput = {
  route: { number: 91061 },
  agentId: 7,
  userId: 42,
  currency: "CNY",
  level: 1,
  config: mj,
  ticketRules: mjRules,
  faceValue: 100,
} as const;

test("pool decision failure falls back to local lose plan without throwing", async () => {
  const plan = await selectScratchPlan(
    {
      finance: async () => {
        throw new Error("finance unavailable");
      },
    },
    planInput,
  );
  assert.equal(plan.selected.id, "lose");
  assert.equal(plan.selected.mode, "PLAYER_LOSE");
  assert.equal(plan.decisionId, "scratch-force-lose");
  assert.ok(plan.selected.winAmount < planInput.faceValue);
});

test("invalid or incomplete pool decision falls back to PLAYER_LOSE", async () => {
  for (const response of [
    { code: 1, selectedCandidateId: "lose", mode: "PLAYER_LOSE", maxPayout: "0.00", decisionId: "x" },
    { code: 0, selectedCandidateId: "invented", mode: "NATURAL", maxPayout: "0.00", decisionId: "bad" },
    { code: 0, selectedCandidateId: "lose", mode: "PLAYER_WIN", maxPayout: "0.00", decisionId: "bad-mode" },
    { code: 0, selectedCandidateId: "lose", mode: "PLAYER_LOSE", maxPayout: "9.99", decisionId: "bad-payout" },
    { code: 0, selectedCandidateId: "lose", mode: "PLAYER_LOSE", maxPayout: "0.00" },
    null,
  ] as const) {
    const plan = await selectScratchPlan(
      {
        finance: async () => response as any,
      },
      planInput,
    );
    assert.equal(plan.selected.id, "lose");
    assert.equal(plan.decisionId, "scratch-force-lose");
  }
});

test("missing lose candidate still throws when pool decision is unusable", async () => {
  const ticketRules = {
    ...mjRules,
    prepareCandidates() {
      return () =>
        [
          {
            id: "natural" as const,
            mode: "NATURAL" as const,
            faceValue: 100,
            winAmount: 100,
            huCount: 2,
            multiplier: 1,
            prizeTier: "NORMAL",
            huMask: Object.freeze(Array.from({ length: 20 }, (_, i) => (i < 2 ? 1 : 2))),
            stops: Object.freeze([0, 0, 0, 0, 0]),
            reelVersion: "test",
          },
        ] as const;
    },
  };
  await assert.rejects(
    () =>
      selectScratchPlan(
        {
          finance: async () => ({
            code: 0,
            selectedCandidateId: "invented",
            mode: "NATURAL",
            maxPayout: "0.00",
            decisionId: "bad",
          }),
        },
        { ...planInput, ticketRules },
      ),
    /PLAYER_LOSE/,
  );
});
