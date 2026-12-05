import type { GameTask, GameSend } from "./game-types";
import type {
  SeatProtocolTable,
  SeatProtocolTableContext,
  SeatRoomInfo,
} from "./seat-protocol-types";
import type {
  SeatFundingMember,
  SeatFundingRequest,
  SeatFundingSession,
} from "./seat-funding-types";
import type { RobotSession } from "./robot-types";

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
