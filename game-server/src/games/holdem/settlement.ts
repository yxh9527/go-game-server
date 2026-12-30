import { roomFee } from "../../core/seat/room-fee";
import type { HoldemHand, HoldemPlayer, HoldemTable } from "./types";

// The stake and premium have already been debited. Only pot profit is taxable.
export function holdemSettlement(
  table: Pick<HoldemTable, "roomType" | "mtt">,
  player: Pick<HoldemPlayer, "uid" | "totalBet" | "folded">,
  potAward: number,
  insurance: HoldemHand["insurance"],
  river: number | undefined,
) {
  const purchase = insurance?.purchases.get(player.uid);
  const bet = purchase?.amount || 0;
  const hit = Boolean(purchase && !player.folded && river != null &&
    insurance?.offers.get(player.uid)?.outs.includes(river));
  const profit = purchase ? (hit ? Math.ceil(bet * purchase.odds) : -bet) : 0;
  const gross = potAward - player.totalBet;
  const tax = table.mtt || Number(table.roomType) === 101 ? 0 : roomFee(gross);
  return {
    tax, bet, hit, profit,
    score: gross - tax + profit,
    payout: potAward - tax + (bet + profit),
  };
}
