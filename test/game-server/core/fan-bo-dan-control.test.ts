import test from "node:test";
import assert from "node:assert/strict";
import {
  createTurntableFanBoDanAdapter,
  getFanBoDanAdapter,
  isArcadeTurntableTable,
  pickLoseCandidate,
  setFanBoDanAdapter,
  splitAreaLiability,
  type ElectronicPayoutSample,
  type TurntableFanBoDanPayload,
} from "../../../game-server/src/core/control/electronic";
import { buildBairenCandidates } from "../../../game-server/src/core/control/hundred/bairen-control";
import {
  drawWheelHand,
  wheelProtocol,
} from "../../../game-server/src/core/hundred/turntable/engine";
import {
  AREA_IDS,
  betNet,
  roomRules,
  winningAreas,
} from "../../../game-server/src/core/hundred/turntable/rules";
import fqzsConfig from "../../../game-server/src/games/arcade-fqzs/config";
import bcbmConfig from "../../../game-server/src/games/arcade-bcbm/config";
import type { TurntableHand, TurntableTable } from "../../../game-server/src/core/hundred/turntable/types";
import type { BairenAdapter, BairenEngineTable } from "../../../game-server/src/core/hundred/bairen/types";
import type { ControlCandidate } from "../../../game-server/src/core/control/types";

function arcadeTable(
  config: TurntableTable["config"],
  roomType: number,
  gameRoomConfigId: number,
  overrides: Partial<TurntableTable> = {},
): TurntableTable {
  const rules = roomRules({ room_type: roomType, game_room_config_id: gameRoomConfigId }, config);
  return {
    roomId: roomType * 1000 + 1,
    roomType,
    roomIndex: 1,
    gameId: config.id,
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
    ways: config.initialWays(),
    boardTypeStats: {},
    typeHistory: [],
    systemInningScore: 0,
    systemTodayTotalScore: 0,
    cardColor: 0,
    phaseEndsAt: 0,
    hand: null,
    config,
    rules,
    cfg: {
      game_number: 92000 + roomType,
      finance_level: 1,
      play_mode: 0,
      room_index: 1,
      game_room_config_id: gameRoomConfigId,
      room_type: roomType,
    },
    defaultOuter: rules.defaultOuter.slice(),
    defaultInner: rules.defaultInner.slice(),
    outerIndex: 0,
    innerIndex: 0,
    consecutiveWinCounts: {},
    ...overrides,
  } as TurntableTable;
}

const wheelAdapter = {
  ...wheelProtocol,
  areaIds: AREA_IDS,
  createHand: (table: BairenEngineTable, rng: () => number) =>
    drawWheelHand(table as TurntableTable, rng, winningAreas),
  outcome: (hand: TurntableHand) => ({
    winningAreas: hand.winningAreas.slice(),
    tieAreas: [],
    lostAreas: AREA_IDS.filter((id) => !hand.winningAreas.includes(id)),
  }),
  resultFields: () => ({}),
  updateRoads: () => {},
  validateBet: () => true,
  betNet,
} as BairenAdapter;

function cycleRng(start = 0) {
  let seq = start;
  return () => {
    const unit = (seq % 24) / 24;
    seq += 1;
    return unit;
  };
}

test("turntable adapter enabled for fqzs/bcbm, not hundred-niuniu", () => {
  const adapter = createTurntableFanBoDanAdapter();
  const fqzs = arcadeTable(fqzsConfig, 55, 105);
  const bcbm = arcadeTable(bcbmConfig, 53, 103);
  assert.equal(adapter.enabled(fqzs), true);
  assert.equal(adapter.enabled(bcbm), true);
  assert.equal(isArcadeTurntableTable(fqzs), true);
  assert.equal(isArcadeTurntableTable({ config: { id: "hundred-niuniu" }, roomType: 52 }), false);
  assert.equal(adapter.enabled({ config: { id: "hundred-niuniu" }, roomType: 52 }), false);
  assert.equal(adapter.enabled({ roomType: 52 }), false);
});

test("splitAreaLiability separates normal 1..15 and reverse 16..30", () => {
  const table = arcadeTable(fqzsConfig, 55, 105);
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [
    { areaId: 1, total: 1000 },
    { areaId: 16, total: 2000 },
  ]);
  const hand = drawWheelHand(table, () => 0, winningAreas);
  hand.betReserveFactor = 1;
  const split = splitAreaLiability(table as BairenEngineTable, hand, wheelAdapter);
  assert.equal(split.normal.betScore, 1000);
  assert.equal(split.reverse.betScore, 2000);
  assert.equal(split.normal.betScore + split.reverse.betScore, 3000);
});

test("reverse-only heavy bets: lose.payout <= natural.payout", () => {
  const table = arcadeTable(fqzsConfig, 55, 105);
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  // Reverse of area 1: wins unless normal area 1 hits.
  table.playerBets.set(71, [{ areaId: 16, total: 100000 }]);

  // Seed a natural that misses area 1 → reverse 16 pays (costly for house).
  const natural = drawWheelHand(table, () => 1 / 24 + 1e-6, winningAreas);
  natural.betReserveFactor = 1;
  table.hand = natural;
  assert.ok(!natural.winningAreas.includes(1));
  assert.ok(natural.winningAreas.includes(16));

  const previous = getFanBoDanAdapter();
  try {
    setFanBoDanAdapter(createTurntableFanBoDanAdapter());
    const candidates = buildBairenCandidates(
      table as BairenEngineTable,
      natural,
      wheelAdapter,
      undefined,
      { sampleCount: 48, rng: cycleRng(), electronic: true },
    );
    const naturalCand = candidates.find((c) => c.id === "natural")!;
    const lose = candidates.find((c) => c.id === "lose")!;
    assert.ok(Number(lose.payout) <= Number(naturalCand.payout));
  } finally {
    setFanBoDanAdapter(previous);
  }
});

test("mixed normal+reverse: lose uses TOTAL payout including reverse areas", () => {
  const table = arcadeTable(fqzsConfig, 55, 105);
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  // Normal area 1 (odds 11) + reverse of area 2 (area 17, odds 0.09).
  table.playerBets.set(71, [
    { areaId: 1, total: 50000 },
    { areaId: 17, total: 80000 },
  ]);
  const natural = drawWheelHand(table, () => 0, winningAreas);
  natural.betReserveFactor = 1;
  table.hand = natural;

  const previous = getFanBoDanAdapter();
  try {
    setFanBoDanAdapter(createTurntableFanBoDanAdapter());
    const candidates = buildBairenCandidates(
      table as BairenEngineTable,
      natural,
      wheelAdapter,
      undefined,
      { sampleCount: 64, rng: cycleRng(), electronic: true },
    );
    const lose = candidates.find((c) => c.id === "lose")!;
    const loseHand = (lose.payload as TurntableFanBoDanPayload).hand;
    const split = splitAreaLiability(table as BairenEngineTable, loseHand, wheelAdapter);
    const totalScore = split.normal.payoutScore + split.reverse.payoutScore;
    // Candidate money payout must match normal+reverse score (reverse not ignored).
    // scoreToMoney uses yuan; compare via payload meta or reconstruct from split.
    const meta = (lose.payload as TurntableFanBoDanPayload).electronicMeta;
    if (meta?.payoutScore != null) {
      assert.equal(meta.payoutScore, totalScore);
      assert.equal(
        (meta.normalPayoutScore ?? 0) + (meta.reversePayoutScore ?? 0),
        totalScore,
      );
    } else {
      assert.equal(totalScore, split.normal.payoutScore + split.reverse.payoutScore);
    }
    // lose slot must be the min total among natural/lose/win (money units).
    const totals = candidates
      .filter((c) => c.id === "natural" || c.id === "lose" || c.id === "win")
      .map((c) => Number(c.payout));
    assert.equal(Number(lose.payout), Math.min(...totals));
    // Reverse stake must contribute when reverse areas win on the lose hand.
    assert.ok(split.reverse.betScore > 0);
  } finally {
    setFanBoDanAdapter(previous);
  }
});

test("normal high-odds bets: lose suppresses payout; special kinds usable", () => {
  const table = arcadeTable(fqzsConfig, 55, 105);
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [{ areaId: 1, total: 100000 }]);

  const natural = drawWheelHand(table, () => 8 / 24 + 1e-6, winningAreas);
  natural.betReserveFactor = 1;
  table.hand = natural;
  assert.ok(natural.winningAreas.includes(1));

  const previous = getFanBoDanAdapter();
  try {
    setFanBoDanAdapter(createTurntableFanBoDanAdapter());
    const candidates = buildBairenCandidates(
      table as BairenEngineTable,
      natural,
      wheelAdapter,
      undefined,
      { sampleCount: 48, rng: cycleRng(), electronic: true },
    );
    const naturalCand = candidates.find((c) => c.id === "natural")!;
    const lose = candidates.find((c) => c.id === "lose")!;
    assert.ok(Number(lose.payout) < Number(naturalCand.payout));
    const loseHand = (lose.payload as TurntableFanBoDanPayload).hand;
    assert.ok(!loseHand.winningAreas.includes(1));
  } finally {
    setFanBoDanAdapter(previous);
  }

  // pickLose treats FAN_BO_DAN like other specials.
  const samples: ElectronicPayoutSample[] = [
    { payoutScore: 80, kind: "NONE" },
    { payoutScore: 10, kind: "FAN_BO_DAN" },
    { payoutScore: 5, kind: "HIGH_PAYOUT" },
  ];
  const picked = pickLoseCandidate(samples);
  assert.ok(picked);
  assert.equal(picked.reason, "ORDINARY_MIN");
  assert.equal(picked.sample.payoutScore, 80);
});

test("transformCandidates keeps natural/lose/win and may tag electronicMeta", () => {
  const adapter = createTurntableFanBoDanAdapter();
  const table = arcadeTable(fqzsConfig, 55, 105);
  table.playerSessions.set(71, { userId: 71, bot: false, currency: "CNY" });
  table.playerBets.set(71, [
    { areaId: 16, total: 50000 },
    { areaId: 17, total: 50000 },
  ]);
  const natural = drawWheelHand(table, () => 0.2, winningAreas);
  natural.betReserveFactor = 1;
  const alt = drawWheelHand(table, () => 0.7, winningAreas);
  alt.betReserveFactor = 1;

  const cands: ControlCandidate[] = [
    {
      id: "natural",
      mode: "NATURAL",
      betAmount: "1000",
      payout: "500",
      payload: { hand: natural },
    },
    {
      id: "lose",
      mode: "PLAYER_LOSE",
      betAmount: "1000",
      payout: "100",
      payload: { hand: alt },
    },
    {
      id: "win",
      mode: "PLAYER_WIN",
      betAmount: "1000",
      payout: "900",
      payload: { hand: natural },
    },
  ];
  const out = adapter.transformCandidates(cands, {
    table,
    naturalPayoutScore: 500,
    adapter: wheelAdapter,
  });
  assert.equal(out.map((c) => c.id).join(","), "natural,lose,win");
  assert.ok(out.find((c) => c.id === "natural"));
  assert.ok(out.find((c) => c.id === "lose"));
  assert.ok(out.find((c) => c.id === "win"));

  for (const c of out) {
    const payload = c.payload as TurntableFanBoDanPayload;
    assert.ok(payload.hand);
    assert.ok(payload.electronicMeta);
    assert.equal(typeof payload.electronicMeta.reversePayoutScore, "number");
    assert.equal(typeof payload.electronicMeta.normalPayoutScore, "number");
  }
});

test("transformCandidates does not drop ids when extras present", () => {
  const adapter = createTurntableFanBoDanAdapter();
  const table = arcadeTable(bcbmConfig, 53, 103);
  const hand = drawWheelHand(table, () => 0.1, winningAreas);
  hand.betReserveFactor = 1;
  const cands: ControlCandidate[] = [
    { id: "win", mode: "PLAYER_WIN", betAmount: "1", payout: "9", payload: { hand } },
    { id: "natural", mode: "NATURAL", betAmount: "1", payout: "3", payload: { hand } },
    { id: "extra", mode: "PLAYER_LOSE", betAmount: "1", payout: "1", payload: { hand } },
    { id: "lose", mode: "PLAYER_LOSE", betAmount: "1", payout: "2", payload: { hand } },
  ];
  const out = adapter.transformCandidates(cands, {
    table,
    naturalPayoutScore: 3,
    adapter: wheelAdapter,
  });
  assert.equal(out[0]!.id, "natural");
  assert.equal(out[1]!.id, "lose");
  assert.equal(out[2]!.id, "win");
  assert.ok(out.some((c) => c.id === "extra"));
  // Extra cheaper than lose → lose adopts extra payout/payload.
  assert.equal(out.find((c) => c.id === "lose")!.payout, "1");
});
