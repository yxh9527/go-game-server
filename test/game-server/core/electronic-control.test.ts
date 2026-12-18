import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyByPayout,
  pickLoseCandidate,
  pickWinCandidate,
  noopFanBoDanAdapter,
  getFanBoDanAdapter,
  setFanBoDanAdapter,
  type ElectronicPayoutSample,
  type FanBoDanAdapter,
} from "../../../game-server/src/core/control/electronic";
import {
  buildBairenCandidates,
  humanLiability,
} from "../../../game-server/src/core/control/hundred/bairen-control";
import {
  drawWheelHand,
  resampleWheelHand,
  wheelProtocol,
} from "../../../game-server/src/core/hundred/turntable/engine";
import {
  AREA_IDS,
  betNet,
  roomRules,
  winningAreas,
} from "../../../game-server/src/core/hundred/turntable/rules";
import fqzsConfig from "../../../game-server/src/games/arcade-fqzs/config";
import type { TurntableHand, TurntableTable } from "../../../game-server/src/core/hundred/turntable/types";
import type { BairenAdapter, BairenEngineTable } from "../../../game-server/src/core/hundred/bairen/types";
import type { ControlCandidate } from "../../../game-server/src/core/control/types";

function fqzsTable(overrides: Partial<TurntableTable> = {}): TurntableTable {
  const rules = roomRules(
    { room_type: 55, game_room_config_id: 105 },
    fqzsConfig,
  );
  return {
    roomId: 55001,
    roomType: 55,
    roomIndex: 1,
    gameId: "arcade-fqzs",
    kind: "hundred",
    agentId: 7,
    inning: 1,
    state: 2,
    playMode: 0,
    people: 1,
    tick: 0,
    visitors: new Set(),
    playerBets: new Map(),
    playerSessions: new Map(),
    totalBetsByArea: Object.fromEntries(AREA_IDS.map((id) => [id, 0])),
    ways: fqzsConfig.initialWays(),
    boardTypeStats: {},
    typeHistory: [],
    systemInningScore: 0,
    systemTodayTotalScore: 0,
    cardColor: 0,
    phaseEndsAt: 0,
    hand: null,
    config: fqzsConfig,
    rules,
    cfg: {
      game_number: 92055,
      finance_level: 1,
      play_mode: 0,
      room_index: 1,
      game_room_config_id: 105,
      room_type: 55,
    },
    defaultOuter: rules.defaultOuter.slice(),
    defaultInner: rules.defaultInner.slice(),
    outerIndex: 0,
    innerIndex: 0,
    consecutiveWinCounts: {},
    ...overrides,
  } as TurntableTable;
}

const fqzsAdapter = {
  ...wheelProtocol,
  areaIds: AREA_IDS,
  createHand: (table, rng) => drawWheelHand(table, rng, winningAreas),
  outcome: (hand) => ({
    winningAreas: hand.winningAreas.slice(),
    tieAreas: [],
    lostAreas: AREA_IDS.filter((id) => !hand.winningAreas.includes(id)),
  }),
  resultFields: () => ({}),
  updateRoads: () => {},
  validateBet: () => true,
  betNet,
} as BairenAdapter;

test("pickLose does not choose HIGH_PAYOUT when an ordinary low payout exists", () => {
  const samples: ElectronicPayoutSample[] = [
    { payoutScore: 100, kind: "NONE" },
    { payoutScore: 50, kind: "NONE" },
    { payoutScore: 10, kind: "HIGH_PAYOUT" },
    { payoutScore: 5, kind: "TONG_PEI" },
    { payoutScore: 1, kind: "TONG_CHI" },
  ];
  const picked = pickLoseCandidate(samples);
  assert.ok(picked);
  assert.equal(picked.reason, "ORDINARY_MIN");
  assert.equal(picked.sample.payoutScore, 50);
  assert.equal(picked.sample.kind, "NONE");
});

test("pickLose falls back to cheapest special when every sample is special", () => {
  const samples: ElectronicPayoutSample[] = [
    { payoutScore: 900, kind: "HIGH_PAYOUT" },
    { payoutScore: 40, kind: "TONG_CHI" },
    { payoutScore: 120, kind: "TONG_PEI" },
  ];
  const picked = pickLoseCandidate(samples);
  assert.ok(picked);
  assert.equal(picked.reason, "SPECIAL_MIN_FALLBACK");
  assert.equal(picked.sample.payoutScore, 40);
  assert.equal(picked.sample.kind, "TONG_CHI");
});

test("classifyByPayout marks extreme tails as HIGH_PAYOUT", () => {
  const payouts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 50000];
  assert.equal(classifyByPayout(0, 50000, { samplePayouts: payouts }), "HIGH_PAYOUT");
  assert.equal(classifyByPayout(0, 0, { samplePayouts: payouts }), "NONE");
  assert.equal(classifyByPayout(100, 400, {}), "HIGH_PAYOUT");
  assert.equal(classifyByPayout(100, 200, {}), "NONE");
});

test("fan-bo-dan noop leaves candidates unchanged", () => {
  const previous = getFanBoDanAdapter();
  try {
    setFanBoDanAdapter(noopFanBoDanAdapter);
    assert.equal(getFanBoDanAdapter().id, "noop");
    assert.equal(getFanBoDanAdapter().enabled({}), false);
    const cands = [
      { id: "natural", mode: "NATURAL", betAmount: "1", payout: "1" },
      { id: "lose", mode: "PLAYER_LOSE", betAmount: "1", payout: "0" },
    ] satisfies ControlCandidate[];
    const out = getFanBoDanAdapter().transformCandidates(cands, {
      table: {},
      naturalPayoutScore: 100,
    });
    assert.equal(out, cands);
    assert.deepEqual(out, cands);
  } finally {
    setFanBoDanAdapter(previous);
  }
});

test("turntable resampleHand changes outer/inner and keeps odds", () => {
  const table = fqzsTable();
  const natural = drawWheelHand(table, () => 0, winningAreas);
  natural.betReserveFactor = 1;
  assert.equal(natural.outerIndex, 0);
  assert.equal(natural.innerIndex, 0);

  const resampled = resampleWheelHand(table, natural, () => 0);
  assert.notEqual(
    `${resampled.outerIndex},${resampled.innerIndex}`,
    `${natural.outerIndex},${natural.innerIndex}`,
  );
  assert.deepEqual(resampled.areaOdds, natural.areaOdds);
  assert.equal(resampled.betReserveFactor, natural.betReserveFactor);
  assert.deepEqual(
    resampled.winningAreas,
    winningAreas(resampled.outerValue, resampled.innerValue),
  );

  const viaProtocol = wheelProtocol.resampleHand!(
    table as unknown as BairenEngineTable,
    natural,
    () => 0.5,
  ) as TurntableHand;
  assert.ok(viaProtocol.areaOdds);
  assert.equal(viaProtocol.betReserveFactor, 1);
  assert.ok(viaProtocol.winningAreas.length > 0);
});

test("buildBairenCandidates for fqzs: lose avoids extreme high payout", () => {
  const table = fqzsTable();
  // Heavy bet on area 1 (odds 11): only outer=1,inner=1 pays that stake.
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 100000 }]);

  // Track index 8 → outerValue 1, innerValue 1 → area 1 wins.
  const natural = drawWheelHand(table, () => 8 / 24 + 1e-6, winningAreas);
  natural.betReserveFactor = 1;
  table.hand = natural;
  assert.equal(natural.outerValue, 1);
  assert.equal(natural.innerValue, 1);
  assert.ok(natural.winningAreas.includes(1), "seed rng hits area 1 for a costly natural");

  const expensive = humanLiability(table as BairenEngineTable, natural, fqzsAdapter);
  assert.ok(expensive.payoutScore > 100000);

  let seq = 0;
  const rng = () => {
    // Cycle through distinct flats so samples cover many outer/inner pairs.
    const unit = (seq % 24) / 24;
    seq += 1;
    return unit;
  };

  const candidates = buildBairenCandidates(
    table as BairenEngineTable,
    natural,
    fqzsAdapter,
    undefined,
    { sampleCount: 48, rng, electronic: true },
  );
  assert.equal(candidates.map((c) => c.id).join(","), "natural,lose,win");

  const lose = candidates.find((c) => c.id === "lose")!;
  const win = candidates.find((c) => c.id === "win")!;
  const loseHand = (lose.payload as { hand: TurntableHand }).hand;
  assert.ok(!loseHand.winningAreas.includes(1), "lose must not land the costly area-1 hit");
  assert.ok(Number(lose.payout) < Number(candidates[0]!.payout));
  assert.ok(Number(win.payout) >= Number(lose.payout));

  const losePayoutScore = humanLiability(table as BairenEngineTable, loseHand, fqzsAdapter)
    .payoutScore;
  assert.ok(losePayoutScore < expensive.payoutScore);
});

test("fan-bo-dan adapter hook runs when enabled for arcade table", () => {
  const table = fqzsTable();
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 13, total: 1000 }]);
  const natural = drawWheelHand(table, () => 0.1, winningAreas);
  natural.betReserveFactor = 1;
  table.hand = natural;

  const previous = getFanBoDanAdapter();
  let seen = 0;
  const stub: FanBoDanAdapter<ControlCandidate> = {
    id: "test-stub",
    enabled(t) {
      return (t as TurntableTable).roomType === 55;
    },
    transformCandidates(cands) {
      seen += 1;
      return cands.map((c) =>
        c.id === "lose" ? { ...c, payout: "0.00" } : c,
      );
    },
  };
  try {
    setFanBoDanAdapter(stub as FanBoDanAdapter);
    const candidates = buildBairenCandidates(
      table as BairenEngineTable,
      natural,
      fqzsAdapter,
      undefined,
      { sampleCount: 8, rng: () => 0.3, electronic: true },
    );
    assert.equal(seen, 1);
    assert.equal(candidates.find((c) => c.id === "lose")!.payout, "0.00");
  } finally {
    setFanBoDanAdapter(previous);
  }
});

test("pickWin selects maximum payout including specials", () => {
  const samples: ElectronicPayoutSample[] = [
    { payoutScore: 10, kind: "NONE" },
    { payoutScore: 999, kind: "HIGH_PAYOUT" },
    { payoutScore: 50, kind: "NONE" },
  ];
  const win = pickWinCandidate(samples);
  assert.ok(win);
  assert.equal(win.payoutScore, 999);
  assert.equal(win.kind, "HIGH_PAYOUT");
});
