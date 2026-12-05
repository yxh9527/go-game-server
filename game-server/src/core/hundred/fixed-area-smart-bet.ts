import type { HundredGame } from "./HundredGame";
import type { SmartBetPolicy } from "./smart-bet-types";

/** Opt-in strategy: use this release's quoted areas and its normal wager entry. */
export function fixedAreaSmartBet(game: Pick<HundredGame, "betOptions" | "betState" | "placeBet">): SmartBetPolicy {
  return {
    strategy: "FIXED",
    allows(table, areaId, amount) {
      const { areas, minBet, maxBet } = game.betOptions(table);
      return amount >= minBet && amount <= maxBet && areas.some((area) => area.areaId === areaId);
    },
    isOpen: (table) => table.state === game.betState(),
    place: (ctx, areaId, total) => game.placeBet(ctx, {
      roomId: ctx.table.roomId,
      roomType: ctx.table.roomType,
      params: [{ areaId, total }],
      customData: 2,
    }),
  };
}
