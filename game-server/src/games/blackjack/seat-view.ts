import type { SeatMessageAdapter, SeatViewLayout, SeatViewProtocol } from "../../core/seat/types";
import { PUSH as ROOM_PUSH } from "../../messages";
import { PUSH } from "./messages";

const ordinary: SeatViewLayout = {
  bottomSeat: "last",
  positionMessages: [PUSH.STATE, PUSH.SETTLE, PUSH.SNAPSHOT, PUSH.ACTION],
  extraPositionFields: ["displaySeat"],
  extraSeatLists: ["players", "actionList", "settleList"],
};

// LiveBlackJack uses fixed native display seats and assigns 9212 directly to
// __myPoint. Its scene needs the available carried score, not a uid envelope.
const live: SeatMessageAdapter = {
  project(table, session, id, payload) {
    if (id !== ROOM_PUSH.GAME_POINT_UPDATE) return payload;
    const member = table.members.find((m) => m.uid === session.userId);
    if (member && "casinoWalletSession" in member && member.casinoWalletSession)
      return member.point + Number(session.wallet || 0);
    if (member) return member.point;
    if (typeof payload === "number") return payload;
    return payload && typeof payload === "object" && "point" in payload ? payload.point : undefined;
  },
};

export function seatView(playMode?: number): SeatViewProtocol {
  return playMode === 1 ? live : ordinary;
}
