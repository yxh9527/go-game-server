import type { GameSend } from "../game-types";
import type { SeatFundingSession } from "../seat/types";

export interface RobotSession extends SeatFundingSession {
  bot: true;
  wallet: number;
}
export interface HundredRobotProfile {
  session: RobotSession;
  openingWallet: number;
  inRoom: boolean;
  canJoinAt: number;
  joinedAt?: number;
  inning?: number | null;
  betsLeft?: number;
  nextBetAt?: number;
}
export interface HundredRobotTable {
  agentId?: number;
  roomId: number;
  roomType: number;
  inning: number;
  people: number;
  state: number | string;
  cfg?: { robot_behavior?: unknown };
  phaseEndsAt?: number;
  hundredSettledInning?: number;
  playerBets?: ReadonlyMap<number, readonly unknown[]>;
  playerSessions?: Map<number, SeatFundingSession>;
  visitors?: Set<number>;
  hundredRobots?: {
    profiles: Map<number, HundredRobotProfile>;
    nextUid: number;
    nextCheckAt: number;
    initialized: boolean;
  };
}
export interface HundredRobotOptions {
  minBet: number;
  maxBet: number;
  areas: readonly { areaId: number; odds?: unknown }[];
}
export interface HundredRobotBet {
  areaId: number;
  total: number;
}
export interface HundredRobotRequest {
  roomId: number;
  roomType: number;
  params: HundredRobotBet[];
}
export interface HundredRobotContext {
  table: HundredRobotTable;
  wallet?: unknown;
  io: {
    broadcast(id: number, payload?: unknown): void;
    forEachPlayer?(visit: (session: SeatFundingSession) => void): void;
    sendUser?(uid: number, id: number, payload?: unknown): void;
  };
}
export interface HundredRobotActionContext extends HundredRobotContext {
  session: RobotSession;
  body: HundredRobotRequest;
  send: GameSend;
}
export interface HundredRobotGame {
  config: { hundredRobotBehavior?: unknown };
  betOptions(table: HundredRobotTable): HundredRobotOptions;
  betState(): number | string;
  placeBet(ctx: HundredRobotActionContext, body: HundredRobotRequest): unknown;
}
export interface RobotCarryReply {
  state?: unknown;
  uid: number;
}
