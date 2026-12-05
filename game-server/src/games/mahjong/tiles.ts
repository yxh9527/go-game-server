import { randomInt } from "node:crypto";
import { FIRST_DOT, LAST_DOT, WHITE_DRAGON, tileRange } from "../../core/mahjong/tiles";

export type MahjongFamily = "jsmj" | "hzxl" | "csmj";
export interface TileRules {
  family: MahjongFamily;
  maxPeople: number;
}

// Original clients: 0..8 tong, 9..17 tiao, 18..26 wan; hzxl 27 = joker.
// Jsmj 27..29 = zhong/fa/bai, 30 = GO flower.
export const suit = (card: number): number =>
  card >= 18 && card <= 26 ? 1 : card >= FIRST_DOT && card <= LAST_DOT ? 2 : card >= 9 && card <= 17 ? 3 : 4;
export const rank = (card: number): number => (card < 27 ? (card % 9) + 1 : 10);
export const counts = (cards: readonly number[]): number[] =>
  cards.reduce((a, c) => {
    a[c]++;
    return a;
  }, Array<number>(31).fill(0));
export const sortTiles = (cards: number[]): number[] => cards.sort((a, b) => a - b);
export function deckFor(rules: TileRules): number[] {
  const first = rules.family === "jsmj" && rules.maxPeople === 2 ? 18 : FIRST_DOT;
  const last = rules.family === "jsmj" ? WHITE_DRAGON : rules.family === "hzxl" ? 27 : 26;
  return tileRange(first, last)
    .flatMap((c) => Array<number>(rules.family === "hzxl" && c === 27 ? 8 : 4).fill(c))
    .concat(rules.family === "jsmj" ? [30, 30, 30, 30] : []);
}
export function shuffled(cards: readonly number[]): number[] {
  const out = cards.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
export function validDeck(deck: unknown, rules: TileRules): deck is number[] {
  if (!Array.isArray(deck)) return false;
  const expected = counts(deckFor(rules)),
    actual = counts([]);
  for (const c of deck) {
    if (!Number.isInteger(c) || c < 0 || c > 30 || ++actual[c] > expected[c]) return false;
  }
  return actual.every((n, i) => n === expected[i]);
}
export function contains(cards: readonly number[], wanted: readonly number[]): boolean {
  const available = counts(cards);
  return wanted.every((c) => Number.isInteger(c) && c >= 0 && c <= 30 && available[c]-- > 0);
}
