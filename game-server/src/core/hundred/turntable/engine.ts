import type { RoomState } from "../../../../../shared/types";
import type { TurntableTable, TurntableHand } from "./types";
import type { BairenAdapter, BairenEngineHand, BairenEngineTable } from "../bairen/types";
import { AREA_IDS, nativeWays, winningAreas as defaultWinningAreas } from "./rules";

const phases = Object.freeze({
  IDLE: -1,
  DEALING: 1,
  BETTING: 2,
  SHOWDOWN: 4,
  SETTLING: 6,
  STATS: 10,
  ENDED: 0,
});

type WinningAreasFn = (outerValue: number, innerValue: number) => number[];

export function drawWheelHand(
  rawTable: RoomState,
  rng: () => number,
  winningAreas: WinningAreasFn,
): TurntableHand {
  const table = rawTable as unknown as TurntableTable;
  const outer = table.defaultOuter || table.rules.defaultOuter;
  const inner = table.defaultInner || table.rules.defaultInner;
  const outerIndex = Math.floor(rng() * outer.length),
    innerIndex = Math.floor(rng() * inner.length);
  const outerValue = outer[outerIndex],
    innerValue = inner[innerIndex];
  return {
    outerIndex,
    innerIndex,
    outerValue,
    innerValue,
    nextInner: inner.slice(),
    winningAreas: winningAreas(outerValue, innerValue),
    tieAreas: [],
    areaOdds: { ...table.rules.betAreaOdds },
  };
}

/**
 * Resample outer/inner for pool control. Keeps frozen areaOdds and betReserveFactor.
 * Prefers a different (outerIndex, innerIndex) than natural when the track allows it.
 */
export function resampleWheelHand(
  rawTable: RoomState | BairenEngineTable,
  natural: TurntableHand | BairenEngineHand,
  rng: () => number,
  winningAreasFn: WinningAreasFn = defaultWinningAreas,
): TurntableHand {
  const table = rawTable as unknown as TurntableTable;
  const prior = natural as TurntableHand;
  const outer = table.defaultOuter || table.rules.defaultOuter;
  const inner = table.defaultInner || table.rules.defaultInner;
  const total = outer.length * inner.length;
  let outerIndex = Math.floor(rng() * outer.length);
  let innerIndex = Math.floor(rng() * inner.length);
  if (
    total > 1 &&
    outerIndex === prior.outerIndex &&
    innerIndex === prior.innerIndex
  ) {
    const flat = (outerIndex * inner.length + innerIndex + 1) % total;
    outerIndex = Math.floor(flat / inner.length);
    innerIndex = flat % inner.length;
  }
  const outerValue = outer[outerIndex]!,
    innerValue = inner[innerIndex]!;
  return {
    outerIndex,
    innerIndex,
    outerValue,
    innerValue,
    nextInner: prior.nextInner?.slice() || inner.slice(),
    winningAreas: winningAreasFn(outerValue, innerValue),
    tieAreas: [],
    areaOdds: { ...(prior.areaOdds || table.rules.betAreaOdds) },
    betReserveFactor: prior.betReserveFactor,
  };
}
export const outcome = (hand: Pick<TurntableHand, "winningAreas">) => ({
  winningAreas: hand.winningAreas.slice(),
  tieAreas: [] as number[],
  lostAreas: AREA_IDS.filter((id) => !hand.winningAreas.includes(id)),
});
export function resultFields(_table: RoomState, hand: TurntableHand) {
  return {
    outerIndex: hand.outerIndex,
    innerIndex: hand.innerIndex,
    outerValue: hand.outerValue,
    innerValue: hand.innerValue,
    nextInner: hand.nextInner.slice(),
    areaOdds: { ...hand.areaOdds },
  };
}
export function updateRoads(rawTable: RoomState, hand: TurntableHand) {
  const table = rawTable as unknown as TurntableTable;
  table.outerIndex = hand.outerIndex;
  table.innerIndex = hand.innerIndex;
  table.ways[1].ways = [...table.ways[1].ways, hand.innerValue].slice(-100);
  table.ways[2].ways = [
    ...table.ways[2].ways,
    { innerValue: hand.innerValue, outerValue: hand.outerValue },
  ].slice(-100);
  const counts = (table.ways[2].winCountMap ||= {});
  counts[hand.innerValue] = (counts[hand.innerValue] || 0) + 1;
  table.consecutiveWinCounts ||= {};
  for (const id of AREA_IDS)
    table.consecutiveWinCounts[id] = hand.winningAreas.includes(id)
      ? (table.consecutiveWinCounts[id] || 0) + 1
      : 0;
}
// Only the cardless transport and clock are common. The game supplies the rules.
export const wheelProtocol = {
  phases,
  emptyCards: () => ({}),
  visibleCards: () => ({}),
  resultCards: () => ({}),
  showdownTypes: () => ({}),
  visibleShowdown: () => ({}),
  roadSnapshot: (table: RoomState) => nativeWays((table as unknown as TurntableTable).ways),
  personalResult: true,
  startBetting: true,
  resampleHand: (table, natural, rng) => resampleWheelHand(table, natural, rng),
  statistics: (rawTable: RoomState) => {
    const table = rawTable as unknown as TurntableTable;
    return {
      defaultOuter: (table.defaultOuter || table.rules.defaultOuter).slice(),
      defaultInner: (table.defaultInner || table.rules.defaultInner).slice(),
      outerIndex: table.outerIndex || 0,
      innerIndex: table.innerIndex || 0,
    };
  },
} satisfies Partial<BairenAdapter>;

export function validateBet(rawTable: RoomState, bets: ReadonlyMap<number, number>) {
  const table = rawTable as unknown as TurntableTable;
  const odds = table.hand?.areaOdds || table.rules.betAreaOdds;
  for (const [id, total] of bets) {
    for (const limit of table.config.lowOddsLimits)
      if (odds[id] < limit.below && total < limit.minBet) return false;
  }
  return true;
}
