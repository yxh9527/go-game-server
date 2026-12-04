import type { RoomPerson, RoomStatsTable, RobotClock } from "./room-types.ts";
import type { WalletSession } from "../wallet/types.ts";

export interface SeatCashSession extends WalletSession {
  icon?: unknown;
  bot?: boolean;
}
export interface SeatCashMember extends RoomPerson {
  uid: number;
  point: number;
  standAfterRound?: boolean;
  departureSession?: SeatCashSession;
}
export interface PartialSeatPayout {
  member: SeatCashMember;
  session: SeatCashSession;
  amount: number;
  reserved: boolean;
  credited: boolean;
  persisted: boolean;
}
export interface RoundSeatPayout {
  member: SeatCashMember;
  amount: number;
  credited: boolean;
  persisted: boolean;
  removed: boolean;
  session?: SeatCashSession | null;
}
export interface SeatAdmissionTable extends RoomStatsTable {
  members: SeatCashMember[];
  observers: RoomPerson[];
  carryMin?: number;
  admissionCheckedInning?: number;
  partialCarryOut?: PartialSeatPayout;
  partialCarryOutTask?: Promise<void>;
  roundAdmission?: { inning: number; payouts: RoundSeatPayout[] };
  admissionTask?: Promise<void>;
  mtt?: { checkedInning?: number; paused?: boolean };
  robotTraffic?: {
    nextCheckAt?: number;
    profiles: ReadonlyMap<number, RobotClock & { session: SeatCashSession }>;
  };
}
export interface SeatAdmissionContext {
  table: SeatAdmissionTable;
  session?: SeatCashSession;
  wallet?: unknown;
  runtime?: { wallet?: unknown; log?: { error(...values: unknown[]): void } };
  io: {
    wallet?: unknown;
    broadcast(id: number, payload?: unknown): void;
    sendUser?(uid: number, id: number, payload?: unknown): void;
    sessionFor?(uid: number): SeatCashSession | undefined;
  };
}
export interface SeatAdmissionGame {
  flushPartialCarryOut(ctx: SeatAdmissionContext): Promise<void> | undefined;
  watch(table: SeatAdmissionTable, session: SeatCashSession): void;
  seated(table: SeatAdmissionTable): readonly SeatCashMember[];
  minPeople(table: SeatAdmissionTable): number;
  shouldStandAfterRound(table: SeatAdmissionTable, member: SeatCashMember): boolean;
  pushRoomSnapshot(ctx: SeatAdmissionContext): void;
}
