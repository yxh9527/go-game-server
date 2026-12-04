import type { HoldemHand } from "../../game-server/src/games/holdem/types.ts";
/** Tests of old/incomplete hand state deliberately omit unrelated fields.
 * Production engine code must initialize a complete HoldemHand. */
export function fixtureHoldemHand(value: Partial<HoldemHand>): HoldemHand {
  return value as HoldemHand;
}
