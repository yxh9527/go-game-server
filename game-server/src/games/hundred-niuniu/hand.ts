import type { RoomState } from "../../../../shared/types";
import type { NiuHand } from "../niuniu/hand";
import type { HundredBet } from "../../core/hundred/types";
import type {
  HundredNiuPosition,
  HundredNiuHand,
  HundredNiuRules,
  HundredNiuTable,
  HundredNiuVisible,
} from "./types";
import { makeDeck, shuffle, shuffleAndCut } from "../../core/cards/deck";
import { evaluate, compareHands } from "../niuniu/hand";
export const areaIds = Object.freeze([1, 2, 3, 4, 5, 6]);
export const positions = Object.freeze(["a", "b", "c", "banker"] as const);
// Original Bairen help includes silver through straight-flush. Use ordinary
// ranking, never ordinary all-blind mode's different ranking or multipliers.
const rankRules = Object.freeze({
  playMode: 1,
  specialCode: [0],
  specialQiLaiCode: [],
  doubleRule: 1,
});
export const rankHand = (cards: number[]) => evaluate(cards, rankRules);
export { compareHands };
// Help caps liability at ten times the stake. The editable special tier has
// a documented development default; ordinary room multipliers are unrelated.
export const payoutMultiple = (rank: Pick<NiuHand, "niuType">, special = 10) =>
  rank.niuType > 10 ? special : Math.max(1, rank.niuType);
export function betNet(
  hand: Pick<
    HundredNiuHand,
    "betReserveFactor" | "winningAreas" | "ranks" | "specialPayoutMultiple"
  >,
  bet: HundredBet,
  odds: Readonly<Record<number, number>>,
) {
  // Pay each wager according to its accepted reserve policy. Only hands with
  // ten-stake reserves use Niuniu multipliers.
  if ((hand.betReserveFactor || 1) !== 10)
    return hand.winningAreas.includes(bet.areaId)
      ? Number((BigInt(bet.total) * BigInt(Math.round(odds[bet.areaId] * 1000))) / 1000n)
      : -bet.total;
  if (!hand.winningAreas.includes(bet.areaId)) return -bet.total;
  const side = positions[(bet.areaId - 1) % 3];
  const rank =
    compareHands(hand.ranks[side], hand.ranks.banker) > 0 ? hand.ranks[side] : hand.ranks.banker;
  const total = bet.total * payoutMultiple(rank, hand.specialPayoutMultiple);
  return Number((BigInt(total) * BigInt(Math.round(odds[bet.areaId] * 1000))) / 1000n);
}
export function createHand(_table: RoomState, rng = Math.random): HundredNiuHand {
  const { deck, cutCardIndex } = shuffleAndCut(makeDeck(), rng);
  const cards = Object.fromEntries(
    positions.map((key, i) => [key, deck.slice(i * 5, i * 5 + 5)]),
  ) as Record<HundredNiuPosition, number[]>;
  const ranks = Object.fromEntries(positions.map((key) => [key, rankHand(cards[key])])) as Record<
    HundredNiuPosition,
    NiuHand
  >;
  const winningAreas = positions
    .slice(0, 3)
    .map((key, i) => (compareHands(ranks[key], ranks.banker) > 0 ? i + 1 : i + 4));
  return {
    cutCardIndex,
    cards,
    ranks,
    fairDeal: {
      cards: deck,
      start: 0,
      actions: positions.flatMap((seat) => Array.from({ length: 5 }, (_, i) => `${seat}_${i + 1}`)),
    },
    winningAreas,
    dealt: deck.slice(0, 20),
    publicIndices: new Set<number>(),
    createdAt: 0,
  };
}
export const visibleCards = (hand: HundredNiuHand, rules: HundredNiuRules): HundredNiuVisible =>
  Object.fromEntries(
    positions.map((key) => [
      key,
      hand.cards[key].map((card, i) => (i < rules.visibleCount ? card : -1)),
    ]),
  );
export const resultCards = (hand: HundredNiuHand) =>
  Object.fromEntries(positions.map((key) => [key, hand.cards[key].slice()]));
export const showdownTypes = (hand: HundredNiuHand) =>
  Object.fromEntries(positions.map((key) => [key, hand.ranks[key].niuType]));
export const outcome = (hand: Pick<HundredNiuHand, "winningAreas">) => ({
  winningAreas: hand.winningAreas.slice(),
  tieAreas: [] as number[],
  lostAreas: areaIds.filter((id) => !hand.winningAreas.includes(id)),
});
export const roadSnapshot = (table: RoomState) => (table as unknown as HundredNiuTable).ways;
export function updateRoads(rawTable: RoomState, hand: Pick<HundredNiuHand, "winningAreas">) {
  const table = rawTable as unknown as HundredNiuTable;
  const records = [
    ...table.ways[2].ways,
    positions.slice(0, 3).map((_, i) => (hand.winningAreas.includes(i + 1) ? 1 : -1)),
  ].slice(-100);
  table.ways[1].ways = Object.fromEntries(
    [1, 2, 3].map((id) => [id, records.map((row) => row[id - 1])]),
  );
  table.ways[2].ways = records;
  Object.assign(table.ways[2], statistics(table));
}
export function statistics(rawTable: RoomState) {
  const table = rawTable as unknown as HundredNiuTable;
  return Object.fromEntries(
    positions
      .slice(0, 3)
      .map((key, i) => [
        key + "WinCount",
        table.ways[2].ways.reduce((sum, row) => sum + (row[i] === 1 ? 1 : 0), 0),
      ]),
  );
}
// Deterministic, bounded development pricing from PUBLIC cards only. Every
// simulation deals disjoint unknown cards and excludes all four public hands.
// This is a fair probability estimate, not an asserted online house formula.
export function conditionalOdds(
  visible: HundredNiuVisible,
  samples = 2048,
  specialPayoutMultiple = 10,
) {
  const known = positions.flatMap((key) => visible[key].filter((card) => card >= 0));
  if (
    known.length !== new Set<number>(known).size ||
    positions.some((key) => visible[key].length !== 5) ||
    positions.some((key) =>
      visible[key].some((card) => !Number.isInteger(card) || card < -1 || card > 51),
    )
  )
    throw new Error("Invalid public cards");
  if (!known.length) return Object.fromEntries(areaIds.map((id) => [id, 1]));
  if (!Number.isInteger(samples) || samples < 1 || samples > 16384)
    throw new Error("Invalid pricing sample limit");
  let seed = 2166136261;
  for (const key of positions)
    for (const card of visible[key]) seed = Math.imul(seed ^ (card + 2), 16777619) >>> 0;
  const rng = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const deck = makeDeck().filter((card) => !known.includes(card));
  const wins = [0, 0, 0],
    losses = [0, 0, 0];
  for (let n = 0; n < samples; n++) {
    const pool = deck.slice();
    let cursor = 0;
    const ranks = positions.map((key) =>
      rankHand(
        visible[key].map((card) => {
          if (card >= 0) return card;
          const j = cursor + Math.floor(rng() * (pool.length - cursor));
          [pool[cursor], pool[j]] = [pool[j], pool[cursor]];
          return pool[cursor++];
        }),
      ),
    );
    for (let i = 0; i < 3; i++) {
      if (compareHands(ranks[i], ranks[3]) > 0)
        wins[i] += payoutMultiple(ranks[i], specialPayoutMultiple);
      else losses[i] += payoutMultiple(ranks[3], specialPayoutMultiple);
    }
  }
  // A continuity correction prevents a rare event missed by finite samples
  // becoming a false impossible event. It never depends on actual hidden cards.
  const odds: Record<number, number> = {};
  wins.forEach((count, i) => {
    odds[i + 1] = Math.floor(((losses[i] + 0.5) / (count + 0.5)) * 1000) / 1000;
    odds[i + 4] = Math.floor(((count + 0.5) / (losses[i] + 0.5)) * 1000) / 1000;
  });
  return odds;
}
export function prepareRound(rawTable: RoomState, hand: HundredNiuHand) {
  const table = rawTable as unknown as HundredNiuTable;
  hand.specialPayoutMultiple = table.rules.specialPayoutMultiple ?? 10;
  hand.areaOdds = conditionalOdds(
    visibleCards(hand, table.rules),
    2048,
    hand.specialPayoutMultiple,
  );
  table.rules.betAreaOdds = { ...hand.areaOdds };
}

/** Keep the already-broadcast visible cards; reshuffle only hidden seats. */
export function resampleHand(
  rawTable: RoomState,
  natural: HundredNiuHand,
  rng = Math.random,
): HundredNiuHand {
  const table = rawTable as unknown as HundredNiuTable;
  const visibleCount = table.rules.visibleCount;
  const known = positions.flatMap((key) => natural.cards[key].slice(0, visibleCount));
  const pool = shuffle(
    makeDeck().filter((card) => !known.includes(card)),
    rng,
    known.length === 0 ? natural.cutCardIndex : 0,
  );
  let cursor = 0;
  const cards = Object.fromEntries(
    positions.map((key) => {
      const seat = natural.cards[key].slice(0, visibleCount);
      while (seat.length < 5) seat.push(pool[cursor++]);
      return [key, seat];
    }),
  ) as Record<HundredNiuPosition, number[]>;
  const ranks = Object.fromEntries(positions.map((key) => [key, rankHand(cards[key])])) as Record<
    HundredNiuPosition,
    NiuHand
  >;
  const winningAreas = positions
    .slice(0, 3)
    .map((key, i) => (compareHands(ranks[key], ranks.banker) > 0 ? i + 1 : i + 4));
  const dealt = positions.flatMap((key) => cards[key]);
  return {
    cards,
    ranks,
    fairDeal: {
      cards: [...dealt, ...pool.slice(cursor)],
      start: 0,
      actions: positions.flatMap((seat) => Array.from({ length: 5 }, (_, i) => `${seat}_${i + 1}`)),
    },
    winningAreas,
    dealt,
    publicIndices: new Set<number>(),
    createdAt: natural.createdAt,
    cutCardIndex: natural.cutCardIndex,
    betReserveFactor: natural.betReserveFactor,
    specialPayoutMultiple: natural.specialPayoutMultiple,
    areaOdds: natural.areaOdds,
  };
}

export default {
  areaIds,
  createHand,
  visibleCards,
  resultCards,
  showdownTypes,
  outcome,
  roadSnapshot,
  updateRoads,
  prepareRound,
  resampleHand,
  statistics,
  betNet,
  emptyCards: () => Object.fromEntries(positions.map((key) => [key, [-1, -1, -1, -1, -1]])),
  visibleShowdown: (visible: HundredNiuVisible) => visible,
  snapshotCards: (visible: HundredNiuVisible) => visible,
};
