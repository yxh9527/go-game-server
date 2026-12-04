import type {
  SeatAdmissionContext,
  SeatAdmissionTable,
  SeatCashMember,
  SeatCashSession,
} from "./seat-admission-types.ts";

/** Seating is reached only after the room connection authenticates a player. */
export interface SeatFundingSession extends SeatCashSession {
  userId: number;
  cashWallet?: unknown;
  clubId?: number;
}
export interface SeatFundingMember extends SeatCashMember {
  pos?: number;
  state?: number;
  lastOperation?: number;
  streetBet?: number;
  dealer?: boolean;
  clubId?: number;
}
export interface SeatFundingTable extends SeatAdmissionTable {
  members: SeatFundingMember[];
}
export interface SeatFundingOptions {
  pos?: unknown;
  buyIn?: unknown;
}
export interface SeatFundingRequest {
  position?: unknown;
  pos?: unknown;
  carryIn?: unknown;
}
export interface SeatFundingTableContext extends SeatAdmissionContext {
  table: SeatFundingTable;
  session?: SeatFundingSession;
  io: SeatAdmissionContext["io"] & {
    forEachPlayer?(visit: (session: SeatFundingSession) => void): void;
  };
}
export interface SeatFundingContext extends SeatFundingTableContext {
  session: SeatFundingSession;
  body?: SeatFundingRequest;
  send(id: number, payload?: unknown): void;
}
export interface SeatCarryPanel {
  reason: number;
  carryMin: number;
  carryDefault: number;
  carryMax: number;
  configCarryMax: number;
  carryBalance: number;
  accountBalance: number;
  leftTime: number;
  freezePoint: number;
  carryInMultiple: number;
  carryType: number;
  carryCustom: number;
  isByServerSettle: boolean;
}
/** Current game hooks remain virtual; adapters do not retain a game singleton. */
export interface SeatFundingGame {
  config: { incrementalSeatUpdates?: boolean };
  maxPeople(table: SeatFundingTable): number;
  nextSeat(table: SeatFundingTable): number;
  roomPolicy(table: SeatFundingTable): { randomSit?: unknown };
  buyIn(table: SeatFundingTable, session: SeatFundingSession): number;
  afterSit(table: SeatFundingTable, member: SeatFundingMember, session: SeatFundingSession): void;
  queueStart(table: SeatFundingTable): void;
  sit(
    table: SeatFundingTable,
    session: SeatFundingSession,
    host: unknown,
    options?: SeatFundingOptions,
  ): SeatFundingMember | null | undefined;
  watch(table: SeatFundingTable, session: SeatFundingSession): void;
  publicMember(member: SeatFundingMember): unknown;
  carryPanel(table: SeatFundingTable, session: SeatFundingSession): SeatCarryPanel;
  expirePendingCarry(ctx: SeatFundingTableContext, now?: number): Set<number>;
  pushRoomSnapshot(ctx: SeatFundingTableContext): void;
}
