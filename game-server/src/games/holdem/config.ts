import { CASH_ROOM_TAX } from "../../core/seat/room-fee";
import { PUSH } from "../../messages";

export default {
  id: "holdem",
  name: "德州扑克",
  kind: "normal" as const,
  roomTypes: [19, 101],
  hundredOverlayByRoomType: { 19: 50 },
  privateSeatMessages: [PUSH.DZPK_OPERATION_PUSH],
  seatFunding: "carry-wager" as const,
  confRoomType: "dzpk",
  minPeople: 2,
  maxPeople: 7,
  betTime: 11,
  defaultSmallBlind: 10,
  defaultBigBlind: 20,
  defaultCarryMin: 500,
  buyInBb: 100,
  startDelayMs: 3000,
  // The client settle sequence takes about four seconds (winner/card/coin
  // animations followed by table reset). Leave a buffer before dealing again.
  nextHandDelayMs: 6000,
  openInsurance: true,
  ...CASH_ROOM_TAX,
};
