/** Stable economic outcome shared by seat PrePay and later settlement. */
export type SeatPrepayOutcome = {
  kind: "seat-prepay";
  roomId: number;
  inning: number;
  payouts: { uid: number; payout: number }[];
};

/** Hash input for seat PrePay: room/inning + reserved human payouts only. */
export function buildSeatPrepayOutcome(
  roomId: number,
  inning: number,
  items: readonly { session: { userId?: number }; payout: number }[],
): SeatPrepayOutcome {
  return {
    kind: "seat-prepay",
    roomId: Number(roomId),
    inning: Number(inning),
    payouts: items
      .map((item) => ({ uid: Number(item.session.userId), payout: Number(item.payout) }))
      .sort((a, b) => a.uid - b.uid || a.payout - b.payout),
  };
}
