import test from "node:test";
import assert from "node:assert/strict";
import { compileReels } from "../../../game-server/src/core/slots/reels";
import { selectScratchPlan } from "../../../game-server/src/core/scratch/control-plan";
import mj from "../../../game-server/src/games/ggl-mjhl/config";
import queen from "../../../game-server/src/games/ggl-queen/config";
import mjRules from "../../../game-server/src/games/ggl-mjhl/rules";
import queenRules from "../../../game-server/src/games/ggl-queen/rules";

test("ordinary circular reel stops preserve the exact stop-count distribution", () => {
  const sampler = compileReels({
    rows: 1,
    strips: [
      [1, 2],
      [1, 2],
    ],
  });
  assert.deepEqual([...sampler.distribution()].sort(), [
    [0, 1n],
    [1, 2n],
    [2, 1n],
  ]);
  for (const target of [0, 1, 2])
    for (let n = 0; n < 8; n++) {
      const spin = sampler.sampleWhere((count) => count === target);
      assert.equal(spin.symbols.filter((symbol) => symbol === 1).length, target);
      assert.ok(spin.stops.every((stop) => stop >= 0 && stop < 2));
    }
  assert.throws(() => sampler.sampleWhere((count) => count === 3), /cannot generate/);
  assert.throws(() => sampler.sample(() => 99n), /random source/);
});

for (const [name, config, ticketRules, expectedVersion] of [
  ["mj", mj, mjRules, "579dc1a32e33f6de23582a8bcff2086689dd9686db5caa6a29b0b05475c59484"],
  ["queen", queen, queenRules, "d7fcb7c115b9bf469038f12121684d05f7047353b7fc6e23b98e3c18b8791aeb"],
] as const)
  test(
    name + ": game-server reel strips can produce every original scratch prize, including 10000x",
    () => {
      const sampler = compileReels(config.reelProfile, config.winSymbol),
        counts = sampler.distribution();
      assert.equal(counts.size, 21);
      assert.equal(
        [...counts.values()].reduce((a, b) => a + b, 0n),
        72n ** 5n,
      );
      for (let count = 0; count <= 20; count++) {
        const sample = sampler.sampleWhere((value) => value === count),
          prize = ticketRules.evaluate(sample.symbols, config);
        assert.equal(sample.symbols.length, 20);
        assert.equal(prize.huCount, count);
        assert.equal(prize.multiplier, count ? config.winMultipliers[count - 1] : 0);
      }
      const candidates = ticketRules.prepareCandidates(config, 1000)();
      assert.ok(candidates.every((c) => c.reelVersion === expectedVersion));
      assert.equal(candidates.length, 3);
      assert.ok(candidates.find((c) => c.id === "win").winAmount > 1000);
      assert.ok(candidates.find((c) => c.id === "lose").winAmount < 1000);
      assert.ok(
        candidates.every((c) => c.winAmount === c.faceValue * ticketRules.evaluate(c.huMask, config).multiplier),
      );
    },
  );

test("pool selection receives mapped game economics and adopts the exact generated result without paying it", async () => {
  const calls = [],
    common = {
      async finance(method, request, agent) {
        calls.push({ method, request, agent });
        const chosen = request.candidates.find((c) => c.id === "lose");
        return {
          code: 0,
          mode: chosen.mode,
          selectedCandidateId: chosen.id,
          maxPayout: chosen.payout,
          decisionId: "confirmed-decision",
        };
      },
    };
  const plan = await selectScratchPlan(common, {
    route: { number: 91061 },
    agentId: 7,
    userId: 42,
    currency: "CNY",
    level: 1,
    config: mj,
    ticketRules: mjRules,
    faceValue: 1000,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "getPoolControlDecision");
  assert.equal(calls[0].request.gameId, 91061);
  assert.equal(calls[0].request.candidates[0].betAmount, "10.00");
  assert.equal(
    plan.selected,
    plan.candidates.find((c) => c.id === "lose"),
  );
  assert.equal(plan.decisionId, "confirmed-decision");
  assert.ok(Object.isFrozen(plan.selected.huMask));
});

test("invalid strips, impossible advertised prizes and unconfirmed decisions cannot produce an issuance plan", async () => {
  assert.throws(
    () =>
      mjRules.prepareCandidates({ ...mj, reelProfile: { rows: 4, strips: Array.from({ length: 5 }, () => [2, 3, 4, 5]) } }, 100),
    /top prize/,
  );
  assert.throws(() => mjRules.prepareCandidates(mj, 123), /denomination/);
  assert.throws(() => compileReels({ rows: 4, strips: [[1, 2]] }), /strip/);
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
        {
          route: { number: 91061 },
          agentId: 7,
          userId: 42,
          currency: "CNY",
          level: 1,
          config: mj,
          ticketRules: mjRules,
          faceValue: 100,
        },
      ),
    /valid generated/,
  );
});
