import type { GameKind } from "../../../../shared/types";
import type { SeatFundingRule } from "./funding-policy";
import type { RoomPerson, RoomStatsTable, RobotClock, RoomStatsHand } from "../room/types";
import type { WalletSession } from "../../wallet/types";
import type { GameSend, GameTask } from "../game-types";
import type { publicSeat, publicObserver } from "../room/member";
import type { RobotSession } from "../robot/types";

export interface SeatGameSettings extends Readonly<Record<string, unknown>> {
  id: string;
  kind: "normal";
  roomTypes: number[];
  confRoomType?: string | number;
  defaultCarryMin?: unknown;
  maxPeople?: number;
  minPeople?: number;
  startDelayMs?: number;
  incrementalSeatUpdates?: boolean;
  seatFunding?: SeatFundingRule;
  seatView?: SeatViewSetting;
  privateSeatMessages?: readonly number[];
  hundredOverlayByRoomType?: Readonly<Partial<Record<number, number>>>;
  robotBehavior?: unknown;
  taxType?: number;
  taxPercent?: number;
}
/** Raw room settings retain game-specific fields until the existing parsers
 * interpret them. The shared carry minimum still uses Number(). */
export interface SeatRoomRow extends Readonly<Record<string, unknown>> {
  game_room_config_id?: number;
  room_type?: number;
  play_mode?: number;
  carry_min?: unknown;
}
export interface SeatCapacityPolicy {
  maxPeople?: number;
  gameStartNum?: number;
  randomSit?: unknown;
  taxType?: number;
  taxPercent?: number;
}
export interface SeatConfigTable extends SeatFundingTable {
  roomRules?: SeatCapacityPolicy;
}
export interface SeatBaseTable {
  gameId: string;
  kind: GameKind;
  roomId: number;
  roomType: number;
  cfg: SeatRoomRow;
  config: SeatGameSettings;
}
export interface SeatCreatedTable extends SeatConfigTable {
  gameId: string;
  kind: GameKind;
  roomId: number;
  roomType: number;
  cfg: SeatRoomRow;
  config: SeatGameSettings;
  createdAt: number;
  expiresAt: number;
  currentInning: number;
  roomState: number;
  phase: string;
  startAt: number;
  dealerPos: number;
  carryMin: number;
}
/** Named shared fields retain their types; other game additions stay unknown. */
export type SeatTableExtras = Partial<SeatCreatedTable> & Readonly<Record<string, unknown>>;
export interface SeatConfigGame {
  config: SeatGameSettings;
  extraTableFields(row: SeatRoomRow): SeatTableExtras;
  roomPolicy(table: SeatConfigTable): SeatCapacityPolicy;
  defaultBuyIn(table: SeatConfigTable): number;
}

export interface SeatCashSession extends WalletSession {
  icon?: unknown;
  bot?: boolean;
}
export interface SeatCashMember extends RoomPerson {
  uid: number;
  point: number;
  quickChangePending?: boolean;
  autoCarry?: { enabled: boolean; target: number };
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
  aofBet?: number;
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
  onAutoCarry?(member: SeatCashMember, amount: number): void;
  flushPartialCarryOut(ctx: SeatAdmissionContext): Promise<void> | undefined;
  watch(table: SeatAdmissionTable, session: SeatCashSession): void;
  seated(table: SeatAdmissionTable): readonly SeatCashMember[];
  minPeople(table: SeatAdmissionTable): number;
  shouldStandAfterRound(table: SeatAdmissionTable, member: SeatCashMember): boolean;
  pushRoomSnapshot(ctx: SeatAdmissionContext): void;
}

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
  carryType?: unknown;
  carryCustom?: unknown;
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

export interface SeatTickRobotProfile {
  session: RobotSession;
  wasSeated: boolean;
  seatedAt: number;
  waitingAt: number;
  canSitAt: number;
  carryAt: number;
  buyIn?: number;
}
export interface SeatTickTable extends SeatProtocolTable {
  startAt: number;
  standby?: boolean;
  botTarget?: number;
  cfg?: { game_room_config_id?: number; play_mode?: number; robot_behavior?: unknown };
  mtt?: {
    id?: number;
    checkedInning?: number;
    paused?: boolean;
    finished?: boolean;
    closed?: boolean;
    clock?: { pauseRequested?: boolean; waitingIndex?: number | null };
  };
  robotTraffic?: {
    nextCheckAt: number;
    nextUid: number;
    lastLeaveInning?: number;
    profiles: Map<number, SeatTickRobotProfile>;
  };
}
export interface SeatTickContext extends Omit<SeatProtocolTableContext, "table"> {
  table: SeatTickTable;
  io: SeatProtocolTableContext["io"] & { prepareRoundSeats?(info: SeatRoomInfo): void };
  deferReleaseStart?: boolean;
}
export interface SeatTickRobotContext extends SeatTickContext {
  session: SeatFundingSession;
  body?: SeatFundingRequest;
  send: GameSend;
}
export interface SeatTickGame {
  config: { startDelayMs?: number; robotBehavior?: unknown };
  maxPeople(table: SeatTickTable): number;
  minPeople(table: SeatTickTable): number;
  seated(table: SeatTickTable): readonly SeatFundingMember[];
  queueStart(table: SeatTickTable): void;
  expirePendingCarry(ctx: SeatTickContext, now: number): Set<number>;
  roomInfo(table: SeatTickTable): SeatRoomInfo;
  startRound(ctx: SeatTickContext): GameTask;
  playTick(ctx: SeatTickContext, now: number): GameTask;
  defaultBuyIn(table: SeatTickTable): number;
  publicMember(member: SeatFundingMember): unknown;
  watch(table: SeatTickTable, session: SeatFundingSession): void;
  onStandUp(ctx: SeatTickRobotContext): void;
  onSitDown(ctx: SeatTickRobotContext): void;
  onCarryScore(ctx: SeatTickRobotContext): void;
  onLeave(ctx: SeatTickRobotContext): number;
}

/** Each table retains the seat protocol in its own release's game config. */
export interface SeatViewLayout {
  readonly positionMessages: readonly number[];
  readonly bottomSeat?: "last";
  readonly extraPositionFields?: readonly string[];
  readonly extraSeatLists?: readonly string[];
}

export interface SeatMessageAdapter {
  project(table: SeatViewTable, session: SeatViewSession, id: number, payload: unknown): unknown;
}

export type SeatViewProtocol = SeatViewLayout | SeatMessageAdapter;
export type SeatViewSetting = SeatViewProtocol | ((playMode?: number) => SeatViewProtocol);

/** Views of the existing room/session owner; interpreting these does not copy state. */
export interface SeatViewMember {
  uid?: number;
  pos: number;
  point: number;
  pendingDeparture?: unknown;
  carryDeadline?: unknown;
}

export interface SeatViewTable {
  kind?: string;
  gameId: string;
  playMode?: number;
  agentId?: number;
  roomId?: number;
  roomRules?: { maxPeople?: number };
  config?: { maxPeople?: number; seatView?: SeatViewSetting };
  members: SeatViewMember[];
  hand?: { players?: { uid?: number }[]; participants?: { uid?: number }[] } | null;
}

export interface SeatViewSession {
  userId?: number;
  wallet?: number;
  seatView?: { key: string; offset: number };
}

/** Untyped wire fields stay unknown. Only position fields are interpreted here. */
export interface SeatViewRow extends Record<string, unknown> {
  pos?: unknown;
  memberList?: unknown;
  memberDeskInfos?: unknown;
}
