import type { RoomPerson, RoomStatsHand } from "./room-types.ts";
import type {
  SeatFundingContext,
  SeatFundingGame,
  SeatFundingMember,
  SeatFundingRequest,
  SeatFundingSession,
  SeatFundingTable,
} from "./seat-funding-types.ts";

/** Some engines retain the seat directly; others keep it under member. */
export interface SeatHandParticipant extends RoomPerson {
  member?: Pick<SeatFundingMember, "uid">;
}
export interface SeatDepartureHand extends RoomStatsHand {
  settled?: boolean;
  statsPlayers?: SeatHandParticipant[];
  participants?: SeatHandParticipant[];
  players?: SeatHandParticipant[];
}
export interface SeatDepartureTable extends SeatFundingTable {
  hand?: SeatDepartureHand | null;
}
export interface SeatDepartureRequest extends SeatFundingRequest {
  carryOutAmount?: unknown;
}
export interface SeatDepartureContext extends SeatFundingContext {
  table: SeatDepartureTable;
  body?: SeatDepartureRequest;
}
/** Delegation preserves the current game's hand/seat policy and snapshots. */
export interface SeatDepartureGame extends Pick<SeatFundingGame, "watch" | "pushRoomSnapshot"> {
  isUnsettledParticipant(table: SeatDepartureTable, uid: number | undefined): boolean;
  holdSeatUntilRoundEnd(table: SeatDepartureTable, member: SeatFundingMember): boolean;
  abandonIfPlaying(ctx: SeatDepartureContext, member: SeatFundingMember): void;
  flushPartialCarryOut(ctx: SeatDepartureContext): Promise<void> | undefined;
}

export type SeatDepartureSession = Pick<SeatFundingSession, "userId">;
