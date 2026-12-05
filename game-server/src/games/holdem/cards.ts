import { cardName, rankValue } from "../../core/cards/deck";

export type PokerHandName =
  | "ROYAL_FLUSH"
  | "STRAIGHT_FLUSH"
  | "FOUR"
  | "FULL_HOUSE"
  | "FLUSH"
  | "STRAIGHT"
  | "TRIPS"
  | "TWO_PAIR"
  | "PAIR"
  | "HIGH";
export interface PokerRank {
  cardTypeId: number;
  name: PokerHandName;
  key: number[];
  best5: number[];
  pokerEnumList: string[];
}
interface RankedCard {
  id: number;
  suit: number;
  value: number;
}
function isStraight(values: readonly number[]): number[] | null {
  const uniq = [...new Set(values)].sort((a, b) => b - a);
  if (uniq.length < 5) {
    return null;
  }
  for (let i = 0; i <= uniq.length - 5; i += 1) {
    if (uniq[i] - uniq[i + 4] === 4) {
      return uniq.slice(i, i + 5);
    }
  }
  if (
    uniq.includes(14) &&
    uniq.includes(5) &&
    uniq.includes(4) &&
    uniq.includes(3) &&
    uniq.includes(2)
  ) {
    return [5, 4, 3, 2, 1];
  }
  return null;
}

export function evaluate7(ids: readonly number[]): PokerRank | null {
  const cards = ids.map((id) => ({
    id,
    suit: Math.floor(id / 13),
    value: rankValue(id),
  }));
  let best: PokerRank | null = null;
  const n = cards.length;
  for (let a = 0; a < n - 4; a += 1) {
    for (let b = a + 1; b < n - 3; b += 1) {
      for (let c = b + 1; c < n - 2; c += 1) {
        for (let d = c + 1; d < n - 1; d += 1) {
          for (let e = d + 1; e < n; e += 1) {
            const five = [cards[a], cards[b], cards[c], cards[d], cards[e]];
            const ranked = rankFive(five);
            if (!best || compareRank(ranked, best) > 0) {
              best = ranked;
            }
          }
        }
      }
    }
  }
  return best;
}

function rankFive(five: readonly RankedCard[]): PokerRank {
  const values = five.map((c) => c.value).sort((a, b) => b - a);
  const suits = five.map((c) => c.suit);
  const flush = suits.every((s) => s === suits[0]);
  const straight = isStraight(values);
  const counts = new Map<number, number>();
  for (const v of values) {
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ids = five.map((c) => c.id);
  if (flush && straight && straight[0] === 14) {
    return pack(10, "ROYAL_FLUSH", straight, ids);
  }
  if (flush && straight) {
    return pack(9, "STRAIGHT_FLUSH", straight, ids);
  }
  if (groups[0][1] === 4) {
    return pack(8, "FOUR", [groups[0][0], groups[1][0]], ids);
  }
  if (groups[0][1] === 3 && groups[1][1] === 2) {
    return pack(7, "FULL_HOUSE", [groups[0][0], groups[1][0]], ids);
  }
  if (flush) {
    return pack(6, "FLUSH", values, ids);
  }
  if (straight) {
    return pack(5, "STRAIGHT", straight, ids);
  }
  if (groups[0][1] === 3) {
    const kickers = groups.slice(1).map((g) => g[0]);
    return pack(4, "TRIPS", [groups[0][0], ...kickers], ids);
  }
  if (groups[0][1] === 2 && groups[1][1] === 2) {
    const pairA = Math.max(groups[0][0], groups[1][0]);
    const pairB = Math.min(groups[0][0], groups[1][0]);
    return pack(3, "TWO_PAIR", [pairA, pairB, groups[2][0]], ids);
  }
  if (groups[0][1] === 2) {
    const kickers = groups.slice(1).map((g) => g[0]);
    return pack(2, "PAIR", [groups[0][0], ...kickers], ids);
  }
  return pack(1, "HIGH", values, ids);
}

function pack(cardTypeId: number, name: PokerHandName, key: number[], ids: number[]): PokerRank {
  return {
    cardTypeId,
    name,
    key,
    best5: ids,
    pokerEnumList: ids.map(cardName),
  };
}

export function compareRank(
  a: Pick<PokerRank, "cardTypeId" | "key">,
  b: Pick<PokerRank, "cardTypeId" | "key">,
): number {
  if (a.cardTypeId !== b.cardTypeId) {
    return a.cardTypeId - b.cardTypeId;
  }
  const n = Math.max(a.key.length, b.key.length);
  for (let i = 0; i < n; i += 1) {
    const dv = (a.key[i] || 0) - (b.key[i] || 0);
    if (dv) {
      return dv;
    }
  }
  return 0;
}
