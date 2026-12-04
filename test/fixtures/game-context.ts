import type { GameContext } from "../../game-server/src/core/game-types.ts";

/** Unit fixtures supply only dependencies exercised by that test. Production
 * handlers construct the full context; this adapter never enters production. */
export function fixtureGameContext<T extends { table: object; io: object } = GameContext>(
  value: object,
): T {
  return value as T;
}
