import type { RoomState } from "../../../../shared/types";
import type { HundredBet } from "../../core/hundred/types";
import type { BairenEngineIO } from "../../core/hundred/bairen/types";
import type {
  HundredBlackjackPosition,
  HundredBlackjackTable,
  HundredBlackjackHand,
  HundredBlackjackRank,
  HundredBlackjackStep,
  HundredBlackjackVisible,
} from "./types";
import { shuffle, shuffleAndCut } from "../../core/cards/deck";
import { PUSH } from "../../messages";
export const areaIds = Object.freeze([1, 2, 3, 4, 5, 6]);
export const positions = Object.freeze(["a", "b", "c", "banker"] as const);
export const phases = Object.freeze({
  IDLE: 0,
  DEALING: 1,
  BETTING: 2,
  STOP_BETTING: 3,
  SHOWDOWN: 4,
  COMPARING: 5,
  SETTLING: 6,
  ENDED: 7,
  SHUFFLING: 8,
});
export const TYPE = Object.freeze({ NORMAL: 1, FIVE_DRAGON: 2, BLACK_JACK: 3, BUST: 4 });
export function evaluate(cards: readonly number[]): HundredBlackjackRank {
  if (!cards.length || cards.some((c) => !Number.isInteger(c) || c < 0 || c > 51))
    throw new Error("Invalid Blackjack cards");
  const low = cards.reduce((sum, card) => sum + Math.min((card % 13) + 1, 10), 0);
  const high = cards.some((card) => card % 13 === 0) && low + 10 <= 21 ? low + 10 : low;
  const cardType =
    low > 21
      ? TYPE.BUST
      : cards.length === 2 && high === 21
        ? TYPE.BLACK_JACK
        : cards.length >= 5
          ? TYPE.FIVE_DRAGON
          : TYPE.NORMAL;
  return { point: low, pointAlt: high, finalPoint: high, cardType };
}
export function compare(player: readonly number[], banker: readonly number[]) {
  const a = evaluate(player),
    b = evaluate(banker);
  const priority = (rank: HundredBlackjackRank) =>
    rank.cardType === TYPE.BUST
      ? 0
      : rank.cardType === TYPE.BLACK_JACK
        ? 3
        : rank.cardType === TYPE.FIVE_DRAGON
          ? 2
          : 1;
  const delta = priority(a) - priority(b);
  if (delta) return Math.sign(delta);
  return a.cardType === TYPE.NORMAL ? Math.sign(a.finalPoint - b.finalPoint) : 0;
}
export const makeShoe = () => Array.from({ length: 312 }, (_, i) => i % 52);
export function newShoe(rawTable: RoomState, rng = Math.random) {
  const table = rawTable as unknown as HundredBlackjackTable;
  const { deck, cutCardIndex } = shuffleAndCut(makeShoe(), rng);
  table.blackjackShoe = {
    cards: deck,
    cutCardIndex,
    cursor: 0,
    cutIndex: table.rules.cutIndex,
  };
  return table.blackjackShoe;
}
function complete(cards: number[], draw: () => number) {
  const initial = evaluate(cards),
    supplySteps: HundredBlackjackStep[] = [];
  while (cards.length < 5 && evaluate(cards).finalPoint < 17) {
    const card = draw();
    cards.push(card);
    const rank = evaluate(cards);
    supplySteps.push({ card, point: rank.point, pointAlt: rank.pointAlt, cardType: rank.cardType });
  }
  const final = evaluate(cards);
  return {
    initialCardType: initial.cardType,
    cardType: final.cardType,
    finalCards: cards.slice(),
    firstPoint: initial.point,
    firstPointAlt: initial.pointAlt,
    finalPoint: final.finalPoint,
    supplySteps,
  };
}
export function createHand(rawTable: RoomState, rng = Math.random): HundredBlackjackHand {
  const table = rawTable as unknown as HundredBlackjackTable;
  const shoe = table.blackjackShoe || newShoe(table, rng);
  if (shoe.cursor >= shoe.cutIndex || shoe.cards.length - shoe.cursor < 20)
    throw new Error("Blackjack shoe requires shuffle");
  const start = shoe.cursor;
  const actions: string[] = [];
  const cards = Object.fromEntries(positions.map((key) => [key, [] as number[]])) as Record<
    HundredBlackjackPosition,
    number[]
  >;
  const draw = (seat: HundredBlackjackPosition) => {
    actions.push(`${seat}_${cards[seat].length + 1}`);
    return shoe.cards[shoe.cursor++];
  };
  for (let round = 0; round < 2; round++)
    for (const key of positions) cards[key].push(draw(key));
  const infos = positions.map((area) => ({ area, ...complete(cards[area], () => draw(area)) }));
  const winningAreas: number[] = [],
    tieAreas: number[] = [],
    lostAreas: number[] = [];
  positions.slice(0, 3).forEach((key, i) => {
    const result = compare(cards[key], cards.banker);
    if (!result) tieAreas.push(i + 1, i + 4);
    else {
      winningAreas.push(result > 0 ? i + 1 : i + 4);
      lostAreas.push(result > 0 ? i + 4 : i + 1);
    }
  });
  return {
    cards,
    cutCardIndex: shoe.cutCardIndex,
    fairDeal: { cards: shoe.cards, start, actions, cutPos: shoe.cutIndex },
    blackJackAreaInfos: infos,
    winningAreas,
    tieAreas,
    lostAreas,
    shoeStart: start,
    shoeEnd: shoe.cursor,
    pricingPool: shoe.cards.slice(start),
    createdAt: 0,
  };
}
export const visibleCards = (hand: HundredBlackjackHand): HundredBlackjackVisible =>
  Object.fromEntries(positions.map((key) => [key + "Cards", [hand.cards[key][0], -1]]));
export const resultCards = (hand: HundredBlackjackHand) =>
  Object.fromEntries(positions.map((key) => [key, hand.cards[key].slice()]));
export const showdownTypes = (hand: HundredBlackjackHand) =>
  Object.fromEntries(positions.map((key) => [key, evaluate(hand.cards[key]).cardType]));
export const outcome = (
  hand: Pick<HundredBlackjackHand, "winningAreas" | "tieAreas" | "lostAreas">,
) => ({
  winningAreas: hand.winningAreas.slice(),
  tieAreas: hand.tieAreas.slice(),
  lostAreas: hand.lostAreas.slice(),
});
export function betNet(
  hand: Pick<HundredBlackjackHand, "winningAreas" | "tieAreas">,
  bet: HundredBet,
  odds: Readonly<Record<number, number>>,
) {
  if (hand.tieAreas.includes(bet.areaId)) return 0;
  if (!hand.winningAreas.includes(bet.areaId)) return -bet.total;
  return Number((BigInt(bet.total) * BigInt(Math.round(odds[bet.areaId] * 1000))) / 1000n);
}
export const resultFields = (_table: RoomState, hand: HundredBlackjackHand) => ({
  blackJackAreaInfos: structuredClone(hand.blackJackAreaInfos),
});
export function statistics(rawTable: RoomState) {
  const table = rawTable as unknown as HundredBlackjackTable;
  const shoe = table.blackjackShoe;
  const dealCardCount =
    table.hand && table.state < phases.SHOWDOWN ? table.hand.shoeStart + 8 : shoe?.cursor || 0;
  return {
    totalCardsNum: 312,
    remainCardsNum: 312 - dealCardCount,
    cutIndex: shoe?.cutIndex ?? table.rules.cutIndex,
    collectCardCount: table.hand?.shoeStart ?? dealCardCount,
    dealCardCount,
    dealRealCount: dealCardCount,
  };
}
export const roadSnapshot = (table: RoomState) => (table as unknown as HundredBlackjackTable).ways;
export function updateRoads(
  rawTable: RoomState,
  hand: Pick<HundredBlackjackHand, "winningAreas" | "tieAreas">,
) {
  const table = rawTable as unknown as HundredBlackjackTable;
  const row = positions
    .slice(0, 3)
    .map((_, i) =>
      hand.tieAreas.includes(i + 1) ? 0 : hand.winningAreas.includes(i + 1) ? 1 : -1,
    );
  const records = [...table.ways[2].ways, row].slice(-100);
  table.ways[1].ways = Object.fromEntries(
    [1, 2, 3].map((id) => [id, records.map((value) => value[id - 1])]),
  );
  table.ways[2].ways = records;
  positions.slice(0, 3).forEach((key, i) => {
    table.ways[2][(key + "WinCount") as "aWinCount" | "bWinCount" | "cWinCount"] = records.filter(
      (value) => value[i] === 1,
    ).length;
  });
}
// Bounded, reproducible fair development prices. Only exposed cards and the
// publicly known remaining shoe composition are used, never its secret order.
export function conditionalOdds(
  visible: HundredBlackjackVisible,
  pool: readonly number[] = makeShoe(),
  samples = 2048,
) {
  if (!Number.isInteger(samples) || samples < 1 || samples > 16384)
    throw new Error("Invalid Blackjack pricing sample limit");
  const known = positions.map((key) => visible[key + "Cards"]?.[0]);
  if (known.some((card) => !Number.isInteger(card) || card < 0 || card > 51))
    throw new Error("Invalid public Blackjack cards");
  const counts: number[] = Array(52).fill(0);
  for (const card of pool) {
    if (!Number.isInteger(card) || card < 0 || card > 51 || ++counts[card] > 6)
      throw new Error("Invalid Blackjack pricing shoe");
  }
  for (const card of known)
    if (--counts[card] < 0) throw new Error("Missing public Blackjack card");
  const deck: number[] = counts.flatMap((n, card) => Array(n).fill(card));
  if (deck.length < 16) throw new Error("Insufficient Blackjack pricing shoe");
  let seed = 2166136261;
  for (const n of [...known, ...counts]) seed = Math.imul(seed ^ (n + 1), 16777619) >>> 0;
  const rng = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const wins = [0, 0, 0],
    losses = [0, 0, 0];
  for (let n = 0; n < samples; n++) {
    const remaining = deck.slice();
    let cursor = 0;
    const draw = () => {
      const i = cursor + Math.floor(rng() * (remaining.length - cursor));
      [remaining[i], remaining[cursor]] = [remaining[cursor], remaining[i]];
      return remaining[cursor++];
    };
    const hands = known.map((card) => [card, draw()]);
    hands.forEach((cards) => complete(cards, draw));
    for (let i = 0; i < 3; i++) {
      const result = compare(hands[i], hands[3]);
      if (result > 0) wins[i]++;
      else if (result < 0) losses[i]++;
    }
  }
  const odds: Record<number, number> = {};
  wins.forEach((count, i) => {
    odds[i + 1] = Math.floor(((losses[i] + 0.5) / (count + 0.5)) * 1000) / 1000;
    odds[i + 4] = Math.floor(((count + 0.5) / (losses[i] + 0.5)) * 1000) / 1000;
  });
  return odds;
}
export function prepareRound(rawTable: RoomState, hand: HundredBlackjackHand) {
  const table = rawTable as unknown as HundredBlackjackTable;
  hand.areaOdds = conditionalOdds(visibleCards(hand), hand.pricingPool);
  table.rules.betAreaOdds = { ...hand.areaOdds };
  delete hand.pricingPool;
}

/** Keep each seat's first card; redeal the rest from a shoe copy (live shoe unchanged). */
export function resampleHand(
  rawTable: RoomState,
  natural: HundredBlackjackHand,
  rng = Math.random,
): HundredBlackjackHand {
  const table = rawTable as unknown as HundredBlackjackTable;
  const shoe = table.blackjackShoe;
  if (!shoe) throw new Error("Blackjack shoe missing for resample");
  const start = natural.shoeStart;
  const firstCards = Object.fromEntries(
    positions.map((key) => [key, natural.cards[key][0]]),
  ) as Record<HundredBlackjackPosition, number>;
  const work = shoe.cards.slice();
  const tail = shuffle(work.slice(start + 4), rng);
  for (let i = 0; i < 4; i += 1) work[start + i] = firstCards[positions[i]];
  for (let i = 0; i < tail.length; i += 1) work[start + 4 + i] = tail[i];
  let cursor = start + 4;
  const actions: string[] = positions.map((key) => `${key}_1`);
  const cards = Object.fromEntries(positions.map((key) => [key, [firstCards[key]]])) as Record<
    HundredBlackjackPosition,
    number[]
  >;
  const draw = (seat: HundredBlackjackPosition) => {
    actions.push(`${seat}_${cards[seat].length + 1}`);
    return work[cursor++];
  };
  for (const key of positions) cards[key].push(draw(key));
  const infos = positions.map((area) => ({ area, ...complete(cards[area], () => draw(area)) }));
  const winningAreas: number[] = [],
    tieAreas: number[] = [],
    lostAreas: number[] = [];
  positions.slice(0, 3).forEach((key, i) => {
    const result = compare(cards[key], cards.banker);
    if (!result) tieAreas.push(i + 1, i + 4);
    else {
      winningAreas.push(result > 0 ? i + 1 : i + 4);
      lostAreas.push(result > 0 ? i + 4 : i + 1);
    }
  });
  return {
    cards,
    cutCardIndex: natural.cutCardIndex,
    fairDeal: { cards: work, start, actions, cutPos: shoe.cutIndex },
    blackJackAreaInfos: infos,
    winningAreas,
    tieAreas,
    lostAreas,
    shoeStart: start,
    shoeEnd: cursor,
    createdAt: natural.createdAt,
    betReserveFactor: natural.betReserveFactor,
    areaOdds: natural.areaOdds,
  };
}
export function beforeRound(
  rawTable: RoomState,
  io: BairenEngineIO,
  now: number,
  rng: () => number,
) {
  const table = rawTable as unknown as HundredBlackjackTable;
  const shoe = table.blackjackShoe;
  if (shoe && shoe.cursor < shoe.cutIndex && shoe.cards.length - shoe.cursor >= 20) return false;
  newShoe(table, rng);
  if (!shoe) return false;
  table.state = phases.SHUFFLING;
  table.phaseEndsAt = now + 3000;
  io.broadcast(PUSH.SHUFFLING_POKERS, {
    roomType: table.roomType,
    roomId: table.roomId,
    ...statistics(table),
    cutCardIndex: table.blackjackShoe?.cutCardIndex,
    cardColor: table.inning % 2,
  });
  return true;
}
export const validateBet = (_table: RoomState, totals: ReadonlyMap<number, number>) =>
  [1, 2, 3].every((id) => !(totals.get(id)! > 0 && totals.get(id + 3)! > 0));
export default {
  areaIds,
  phases,
  createHand,
  visibleCards,
  resultCards,
  showdownTypes,
  outcome,
  resultFields,
  personalResult: true,
  statistics,
  roadSnapshot,
  updateRoads,
  prepareRound,
  resampleHand,
  beforeRound,
  validateBet,
  betNet,
  dealSeconds: 4,
  stopSeconds: 1,
  compareSeconds: 5,
  revealSeconds: (table: RoomState) =>
    5 +
    (table as unknown as HundredBlackjackTable).hand!.blackJackAreaInfos.reduce(
      (n, info) => n + info.supplySteps.length,
      0,
    ) *
      1.2,
  emptyCards: () => Object.fromEntries(positions.map((key) => [key + "Cards", [-1, -1]])),
  visibleShowdown: (visible: HundredBlackjackVisible) =>
    Object.fromEntries(positions.map((key) => [key, visible[key + "Cards"]])),
  snapshotCards: (visible: HundredBlackjackVisible) => visible,
};
