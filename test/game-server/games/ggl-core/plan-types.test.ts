import test from "node:test";
import assert from "node:assert/strict";
import { ticketFixture } from "../../../fixtures/hot-tickets.mts";
import mj from "../../../../game-server/src/games/ggl-mjhl/reel-config.ts";
import queen from "../../../../game-server/src/games/ggl-queen/reel-config.ts";
import { compileReels } from "../../../../game-server/src/core/slots-reels.ts";
import type { ReelProfile, ReelRandom } from "../../../../game-server/src/core/slots-reels.ts";
import type {
  ScratchDecisionRequest,
  ScratchDecisionResponse,
  ScratchPlanFinance,
} from "../../../../game-server/src/games/ggl-core/control-plan.ts";

test("conditional sampling keeps exact eligible weights and rejects out-of-bound entropy", () => {
  const sampler = compileReels({
      rows: 1,
      strips: [
        [1, 2],
        [1, 2],
      ],
    }),
    observed: number[] = [];
  for (let cursor = 0n; cursor < 3n; cursor++) {
    const bounds: bigint[] = [];
    const spin = sampler.sampleWhere(
      (count) => count > 0,
      (limit) => {
        bounds.push(limit);
        return bounds.length === 1 ? cursor : 0n;
      },
    );
    assert.equal(bounds[0], 3n);
    observed.push(spin.symbols.filter((symbol) => symbol === 1).length);
  }
  assert.deepEqual(observed.sort(), [1, 1, 2]);
  for (const invalid of [() => -1n, (limit: bigint) => limit, () => 0 as unknown as bigint]) {
    assert.throws(() => sampler.sample(invalid), /random source/);
    assert.throws(() => sampler.sampleWhere((count) => count > 0, invalid), /random source/);
  }
  assert.throws(() => sampler.sampleWhere((count) => count > 2), /cannot generate/);
});

test("frozen profiles reuse the weak sampler while mutable profiles and returned distributions stay isolated", () => {
  const profile: ReelProfile = Object.freeze({
    rows: 1,
    strips: Object.freeze([Object.freeze([1, 2])]),
  });
  const first = compileReels(profile);
  assert.equal(compileReels(profile), first);
  const copied = first.distribution();
  copied.set(1, 999n);
  copied.clear();
  assert.deepEqual(
    [...first.distribution()],
    [
      [1, 1n],
      [0, 1n],
    ],
  );
  const mutable = { rows: 1, strips: [[1, 2]] },
    before = compileReels(mutable);
  mutable.strips[0][1] = 1;
  const after = compileReels(mutable);
  assert.notEqual(after, before);
  assert.deepEqual(
    [...before.distribution()],
    [
      [1, 1n],
      [0, 1n],
    ],
  );
  assert.deepEqual([...after.distribution()], [[1, 2n]]);
  assert.ok(Object.isFrozen(after.sample(() => 0n).symbols));
});

for (const [name, profile] of [
  ["mj", mj],
  ["queen", queen],
] as const) {
  test(
    name +
      ": a pending finance decision retains its exact generated candidates across real plan replacement",
    async () => {
      const f = ticketFixture();
      try {
        f.write(0);
        const old: typeof import("../../../../game-server/src/games/ggl-core/control-plan.ts") =
          await f.load("ggl-core/control-plan.ts", 0);
        let release!: (response: ScratchDecisionResponse) => void;
        const pending = new Promise<ScratchDecisionResponse>((resolve) => {
          release = resolve;
        });
        const calls: ScratchDecisionRequest[] = [];
        const common: ScratchPlanFinance = {
          async finance(method, request, agent) {
            assert.equal(method, "getPoolControlDecision");
            assert.equal(agent, 7);
            calls.push(request);
            return calls.length === 1 ? pending : { code: 0, ...decision(request) };
          },
        };
        const random: ReelRandom = () => 0n;
        const settings = {
          route: { number: 91061 },
          agentId: 7,
          userId: 42,
          currency: "CNY",
          level: 1,
          profile,
          faceValue: 1000,
          roundId: "original-round",
        };
        const expected = old.scratchCandidates(profile, 1000, { rng: random });
        const accepted = old.selectScratchPlan(common, settings, { rng: random });
        assert.equal(calls.length, 1);
        const sent = structuredClone(calls[0]);
        f.write(1);
        const next: typeof old = await f.load("ggl-core/control-plan.ts", 1);
        assert.notEqual(next.selectScratchPlan, old.selectScratchPlan);
        const current = await next.selectScratchPlan(
          common,
          { ...settings, roundId: "next-round" },
          { rng: random },
        );
        release({ code: 0, ...decision(calls[0]) });
        const original = await accepted;
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[0], sent);
        assert.equal(original.roundId, "original-round");
        assert.equal(current.roundId, "next-round");
        assert.deepEqual(original.candidates, expected);
        assert.deepEqual(current.candidates, expected);
        assert.equal(original.selected, original.candidates[1]);
        assert.equal(current.selected, current.candidates[1]);
        assert.ok(Object.isFrozen(original));
        assert.ok(Object.isFrozen(original.selected));
        assert.ok(Object.isFrozen(original.selected.huMask));
        assert.ok(Object.isFrozen(original.selected.stops));
      } finally {
        f.close();
      }
    },
  );
}

function decision(request: ScratchDecisionRequest) {
  const candidate = request.candidates[1];
  return {
    selectedCandidateId: candidate.id,
    mode: candidate.mode,
    maxPayout: candidate.payout,
    decisionId: "confirmed-" + request.roundId,
  };
}
