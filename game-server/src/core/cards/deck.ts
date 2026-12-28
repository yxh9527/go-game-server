import { randomInt } from "node:crypto";

const SUITS = ["DIAMOND", "CLUB", "HEART", "SPADE"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

export function cardName(id: number): string {
  return `${SUITS[Math.floor(id / 13)]}_${RANKS[id % 13]}`;
}

export function rankValue(id: number): number {
  const rank = id % 13;
  return rank === 0 ? 14 : rank + 1;
}

export function makeDeck(): number[] {
  return Array.from({ length: 52 }, (_, i) => i);
}

// A full replacement shuffle must reuse the cut already announced for this deal.
// Shuffling just the undealt tail does not start a new shoe.
export function shuffle(deck: readonly number[], rng = Math.random, cutCardIndex = 0): number[] {
  const cards = deck.slice();
  for (let i = cards.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cutCardIndex === 0 ? cards : cutDeck(cards, cutCardIndex).deck;
}

// Move the top packet to the bottom. A supplied zero preserves an already ordered fixture.
export function cutDeck(cards: readonly number[], cutCardIndex = randomInt(1, cards.length)) {
  if (!Number.isSafeInteger(cutCardIndex) || cutCardIndex < 0 || cutCardIndex >= cards.length)
    throw new RangeError("Invalid deck cut");
  return { deck: cards.slice(cutCardIndex).concat(cards.slice(0, cutCardIndex)), cutCardIndex };
}

export function shuffleAndCut(cards: readonly number[], rng = Math.random) {
  const shuffled = shuffle(cards, rng);
  if (rng === Math.random) return cutDeck(shuffled);
  return cutDeck(shuffled, 1 + Math.floor(rng() * (shuffled.length - 1)));
}
