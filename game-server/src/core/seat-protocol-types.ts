import type { GameSend } from "./game-types.ts";
import type { publicSeat, publicObserver } from "./member.ts";
import type { SeatDepartureRequest, SeatDepartureTable } from "./seat-departure-types.ts";
import type {
  SeatFundingMember,
  SeatFundingSession,
  SeatFundingTableContext,
} from "./seat-funding-types.ts";

export interface SeatProtocolTable extends SeatDepartureTable {
  roomId: number;
  roomType: number;
  currentInning: number;
  mtt?: { id?: number; checkedInning?: number; paused?: boolean };
}
export interface SeatProtocolSession extends SeatFundingSession {
  ws?: object;
}
export interface SeatProtocolRequest extends SeatDepartureRequest {
  buttonCode?: unknown;
}
export interface SeatProtocolTableContext extends Omit<
  SeatFundingTableContext,
  "table" | "session" | "io"
> {
  table: SeatProtocolTable;
  session?: SeatProtocolSession;
  send?: GameSend;
  incrementalSeatUpdates?: boolean;
  io: Omit<SeatFundingTableContext["io"], "forEachPlayer"> & {
    send?(socket: object | undefined, messageId: number, payload?: unknown): void;
    forEachPlayer?(visit: (session: SeatProtocolSession) => void): void;
  };
}
export interface SeatProtocolContext extends SeatProtocolTableContext {
  session: SeatProtocolSession;
  send: GameSend;
  body?: SeatProtocolRequest;
}
export type SeatRoomSeat = Partial<ReturnType<typeof publicSeat>> & { point: number };
export interface SeatRoomInfo {
  roomId: number;
  roomType: number;
  currentInning: number;
  gameTime: number;
  leftTime: number;
  maxPeople: number;
  roomState: number;
  memberList: SeatRoomSeat[];
  OBmemberList: ReturnType<typeof publicObserver>[];
  roomStart: boolean;
  memberNum: number;
  isMtt?: boolean;
  mttId?: number;
}
/** Games add their own configuration fields; shared fields keep their types. */
export type SeatRoomExtras = Partial<SeatRoomInfo> & Readonly<Record<string, unknown>>;
export interface SeatProtocolGame {
  config: { incrementalSeatUpdates?: boolean };
  maxPeople(table: SeatProtocolTable): number;
  minPeople(table: SeatProtocolTable): number;
  seated(table: SeatProtocolTable): readonly SeatFundingMember[];
  extraRoomInfo(table: SeatProtocolTable): SeatRoomExtras;
  roomInfo(table: SeatProtocolTable): SeatRoomInfo;
  expirePendingCarry(ctx: SeatProtocolTableContext): Set<number>;
  onPlayingSnapshot(ctx: SeatProtocolContext): void;
  onCarryOut(ctx: SeatProtocolContext): boolean | Promise<boolean>;
  isUnsettledParticipant(table: SeatProtocolTable, uid: number): boolean;
  holdSeatUntilRoundEnd(table: SeatProtocolTable, member: SeatFundingMember): boolean;
  onStandUp(ctx: SeatProtocolContext): void;
  onSitDown(ctx: SeatProtocolContext): void;
  onCarryIn(ctx: SeatProtocolContext): void;
  onCarryScore(ctx: SeatProtocolContext): void;
}
