import type { WalletSession } from "../../wallet/types";
import { rebindCarrySession } from "../../wallet/carry";
import type { SeatDepartureTable } from "./types";

// Only the resident hand can be resumed. Never serialize a socket, restore a
// hand from a report, or recreate a carry from the displayed chip count.
interface ActiveHand {
  actorUid?: number;
  deadline?: number;
  lotterySeatBooks?: Map<number, { session: WalletSession }>;
}
type OfflineSeat = {
  disconnected?: boolean;
  missedTurnDeadline?: number;
};

export function retainDisconnectedSeat(table: SeatDepartureTable, session: WalletSession): boolean {
  const member = table.members.find((m) => m.uid === session.userId);
  if (!member || member.bot || member.pendingDeparture || member.carryDeadline || !table.hand)
    return false;
  // Keep the original account for cash-out and reports if nobody returns.
  // pendingDeparture/standAfterRound would trigger an immediate auto-action.
  Object.defineProperty(member, "departureSession", {
    configurable: true, writable: true, enumerable: false, value: session,
  });
  member.disconnected = true;
  return true;
}

export function resumeSeat(
  table: SeatDepartureTable, session: WalletSession, carryToken?: string,
): boolean {
  const member = table.members?.find((m) => m.uid === session.userId);
  if (!member?.disconnected) return true;
  const old = member.departureSession;
  if (!old || old.userId !== session.userId ||
      Number(old.agentId || 0) !== Number(session.agentId || 0) ||
      (old.currency || "CNY") !== (session.currency || "CNY") ||
      !table.hand || table.roundAdmission || member.pendingDeparture) return false;
  const hand = table.hand as ActiveHand;
  if (!rebindCarrySession(member, table, session, carryToken)) return false;
  const wallet = Object.getOwnPropertyDescriptor(old, "cashWallet");
  if (wallet) Object.defineProperty(session, "cashWallet", wallet);
  const book = hand.lotterySeatBooks?.get(member.uid);
  if (book) book.session = session;
  // The join can land between the deadline and the next server tick.
  if (hand.actorUid === member.uid && hand.deadline && Date.now() >= hand.deadline)
    (member as OfflineSeat).missedTurnDeadline = hand.deadline;
  // Some games retain the hand during the result animation. Never start the
  // next hand on behalf of someone who missed this hand's settlement.
  if (table.hand.settled) member.standAfterRound = true;
  delete member.disconnected;
  delete member.departureSession;
  return true;
}

export function missedOfflineTurn(member: object, deadline: number): boolean {
  const seat = member as OfflineSeat;
  return !!seat.disconnected || seat.missedTurnDeadline === deadline;
}
