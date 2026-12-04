import type { RoomState } from "../../../shared/types.ts";
import type { TurntableTable, TurntableHand } from "./turntable-types.ts";
import { rel } from "../rel.ts";
const v = new URL(import.meta.url).searchParams.get("v") || "0";
const { createBairenEngine } = await rel<typeof import("./bairen-engine.ts")>(
  import.meta.url,
  "./bairen-engine.ts",
  v,
);
const { AREA_IDS, winningAreas, betNet } = await rel<typeof import("./turntable-rules.ts")>(
  import.meta.url,
  "./turntable-rules.ts",
  v,
);

export const phases = Object.freeze({
  IDLE: -1,
  DEALING: 1,
  BETTING: 2,
  SHOWDOWN: 4,
  SETTLING: 6,
  STATS: 10,
  ENDED: 0,
});
export function createHand(rawTable: RoomState, rng = Math.random): TurntableHand {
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
export const engine = createBairenEngine({
  phases,
  areaIds: AREA_IDS,
  createHand,
  outcome,
  updateRoads,
  resultFields,
  emptyCards: () => ({}),
  visibleCards: () => ({}),
  resultCards: () => ({}),
  showdownTypes: () => ({}),
  visibleShowdown: () => ({}),
  roadSnapshot: (table: RoomState) => (table as unknown as TurntableTable).ways,
  personalResult: true,
  betNet,
  startBetting: true,
  revealSeconds: () => 3,
  settleSeconds: 15,
  statistics: (rawTable: RoomState) => {
    const table = rawTable as unknown as TurntableTable;
    return {
      defaultOuter: (table.defaultOuter || table.rules.defaultOuter).slice(),
      defaultInner: (table.defaultInner || table.rules.defaultInner).slice(),
      outerIndex: table.outerIndex || 0,
      innerIndex: table.innerIndex || 0,
    };
  },
  validateBet: (rawTable: RoomState, bets: ReadonlyMap<number, number>) => {
    const table = rawTable as unknown as TurntableTable;
    return [...bets].every(([id, total]) => {
      const odds = (table.hand?.areaOdds || table.rules.betAreaOdds)[id];
      return odds >= 0.1 || total >= (odds < 0.01 ? 1000 : 100);
    });
  },
});
