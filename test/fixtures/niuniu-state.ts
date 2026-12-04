import type { NiuHand } from "../../game-server/src/games/niuniu/hand.ts";

/** Payout-only fixtures omit unrelated display fields. Production evaluation
 * must still return the full hand result. */
export function fixtureNiuniuHandResult(
  value: Pick<NiuHand, "strength" | "tie" | "belv">,
): NiuHand {
  return value as NiuHand;
}
