import type { SeatDisplayMember, UserInfo } from "./member.ts";
import type { WalletSession } from "../wallet/types.ts";
import type { GameTable } from "../../../shared/types.ts";
import type { PartialSeatPayout, RoundSeatPayout } from "./seat-admission-types.ts";
import type { GameTableSeed } from "./game-types.ts";
import type { SeatTickTable } from "./seat-tick-types.ts";

export interface RoomPerson extends SeatDisplayMember {
  bot?: boolean;
  pendingDeparture?: boolean;
  openingPoint?: number;
  hole?: readonly unknown[];
}
export interface RoomClosingSession extends WalletSession {
  inRoom?: boolean;
  roomClosing?: boolean;
}
export interface RoomClosurePayout {
  uid: number;
  amount: number;
  credited: boolean;
  persisted: boolean;
  session?: WalletSession;
}
export interface RoomClosure {
  closedAt: number;
  payouts: Map<number, RoomClosurePayout>;
  sessions?: [object, RoomClosingSession][];
}
export interface GameplayClock {
  deadline?: number;
  botActAt?: number;
}
export interface RobotClock {
  seatedAt?: number;
  waitingAt?: number;
  canSitAt?: number;
  carryAt?: number;
}
export interface RoomLifecycle {
  kind?: string;
  roomType?: number;
  roomId?: number;
  agentId?: number;
  gameId?: string;
  playMode?: number;
  cfg?: { game_room_config_id?: number; play_mode?: number };
  createdAt?: number;
  expiresAt?: number;
  closing?: boolean;
  retired?: boolean;
  retireWhenHandEnds?: boolean;
  phase?: string;
  startAt?: number;
  currentInning?: number;
  hand?: GameplayClock | null;
  members?: RoomPerson[];
  observers?: RoomPerson[];
  roomFeatures?: { startedAt?: number; totalHands?: number };
  humanPresenceSeen?: boolean;
  emptySinceHands?: number;
  suspendedAt?: number;
  robotTraffic?: { nextCheckAt?: number; profiles: ReadonlyMap<unknown, RobotClock> };
  closure?: RoomClosure;
}
export interface RoomPlayerStats {
  uid: number;
  totalPoint: number;
  carryOutPoint: number;
  totalHands: number;
  totalStream: number;
  winLostScore: number;
  userInfo?: UserInfo;
  userName?: string;
  userIcon?: string;
}
export interface RoomStats {
  players: Map<number, RoomPlayerStats>;
  startedAt: number;
  totalHands: number;
  totalStream: number;
  totalPot: number;
  settledInning: number;
  maxPot?: number;
}
export interface RoomStatsHand extends GameplayClock {
  statsPlayers?: RoomPerson[];
  pot?: number;
}
export interface RoomResult {
  uid?: number;
  score?: number;
  xiaZhuData?: number;
  tax?: number;
  take?: number;
}
export interface RoomStatsTable extends RoomLifecycle {
  roomFeatures?: RoomStats;
  hand?: RoomStatsHand | null;
  currentActivePoint?: number;
  roomRules?: { taxType?: number; taxPercent?: number };
  config?: { id?: string; taxType?: number; taxPercent?: number };
  beginSeatFinance?(hand: RoomStatsHand, players: readonly RoomPerson[]): void;
  finishSeatFinance?(
    hand: RoomStatsHand | null | undefined,
    results: readonly RoomResult[],
    publicResult?: unknown,
  ): void;
  recordUserCenter?(results: readonly RoomResult[], options: { publicResult?: unknown }): void;
}
export interface RoomFeatureContext {
  table: RoomStatsTable;
  io: { broadcast(messageId: number, payload?: unknown): void };
}
export interface RoomFeatureRequestContext {
  table: RoomStatsTable;
  send(messageId: number, payload?: unknown): void;
}
export interface SeatRobotProfile extends RobotClock {
  session: WalletSession;
  wasSeated: boolean;
}
export interface SeatRobotTraffic {
  nextCheckAt: number;
  nextUid: number;
  profiles: Map<number, SeatRobotProfile>;
}
/** Shared initialization guarantees without an arbitrary game-state index. */
export interface SeatCreationState extends GameTableSeed {
  createdAt: number;
  expiresAt: number;
  currentInning: number;
  roomState: number;
  phase: string;
  observers: RoomPerson[];
  startAt: number;
  dealerPos: number;
  carryMin: number;
  roomFeatures?: RoomStats;
  robotTraffic?: SeatTickTable["robotTraffic"];
  botTarget?: number;
  emptySinceHands?: number;
  suspendedAt?: number;
  partialCarryOut?: PartialSeatPayout;
  partialCarryOutTask?: Promise<void>;
  roundAdmission?: { inning: number; payouts: RoundSeatPayout[] };
  admissionTask?: Promise<void>;
  admissionCheckedInning?: number;
}
/** The base class still supports legacy game extensions. Named room ledgers
 * are typed here; per-game state is migrated in its concrete engine. */
export interface SeatRuntimeTable extends GameTable {
  createdAt: number;
  expiresAt: number;
  roomFeatures?: RoomStats;
  robotTraffic?: SeatRobotTraffic;
  botTarget?: number;
  emptySinceHands?: number;
  suspendedAt?: number;
  partialCarryOut?: PartialSeatPayout;
  partialCarryOutTask?: Promise<void>;
  roundAdmission?: { inning: number; payouts: RoundSeatPayout[] };
  admissionTask?: Promise<void>;
  admissionCheckedInning?: number;
}
