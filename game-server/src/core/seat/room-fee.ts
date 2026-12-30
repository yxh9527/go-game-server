// Cash games use integer points. Settle once per player after all pots/areas.
export const CASH_ROOM_TAX = { taxType: 2, taxPercent: 500, maxTax: 0 } as const;

export function roomFee(netWin: number): number {
  if (!Number.isSafeInteger(netWin)) throw new RangeError("Invalid room fee base");
  return netWin > 0 ? Math.floor(netWin / (10000 / CASH_ROOM_TAX.taxPercent)) : 0;
}
