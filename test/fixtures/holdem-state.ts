import type { HoldemHand } from "../../game-server/src/games/holdem/types";
/** Tests of old/incomplete hand state deliberately omit unrelated fields.
 * Production engine code must initialize a complete HoldemHand.
 * Always provide a mutable deck array so settle/fair commit never crashes. */
export function fixtureHoldemHand(value: Partial<HoldemHand>): HoldemHand {
  return {
    deck: Array.from({ length: 52 }, (_, i) => i),
    deckPos: 0,
    ...value,
  } as HoldemHand;
}
