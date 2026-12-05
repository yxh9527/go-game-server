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

export function shuffle(deck: readonly number[], rng: () => number = Math.random): number[] {
  const cards = deck.slice();
  for (let i = cards.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}
