import type { GameKind } from "../../../shared/types.ts";
import type { GameTableSeed, GameContext, TableContext } from "./game-types.ts";
import type { SeatFundingSession } from "./seat-funding-types.ts";
import type { HundredRobotTable } from "./robot-types.ts";

export interface HundredPhase {
  state: number;
  cycle: number;
  seconds: number;
  skip?: boolean;
}
export interface HundredSettings extends Readonly<Record<string, unknown>> {
  id: string;
  kind: GameKind;
  roomTypes: number[];
  confRoomType?: string | number;
  odds?: Readonly<Record<number, unknown>>;
  rejectZeroOdds?: boolean;
  minBet?: unknown;
  defaultMaxBet?: unknown;
  tickCycle?: number;
  timedPhases?: HundredPhase[];
  hundredRobotBehavior?: unknown;
}
export interface HundredBet {
  areaId: number;
  total: number;
}
export interface HundredSnapshot {
  roomType: number;
  roomId: number;
  inning: number;
  state: number | string;
  points?: number;
  myBets?: HundredBet[];
  totalBetsByArea: HundredBet[] | Record<number, number>;
}
export interface HundredRequest {
  roomId?: unknown;
  roomType?: unknown;
  customData?: unknown;
  params?: unknown;
}
export interface HundredTable extends HundredRobotTable {
  gameId: string;
  agentId?: number;
  roomIndex: number;
  tick: number;
  cfg: { hundred_min_bet?: unknown; hundred_max_bet?: unknown; robot_behavior?: unknown };
  rules?: { betAreaOdds?: Readonly<Record<number, unknown>>; minBet?: unknown; maxBet?: unknown };
  playerBets: Map<number, HundredBet[]>;
  playerSessions: Map<number, SeatFundingSession>;
  visitors: Set<number>;
  totalBetsByArea: HundredBet[] | Record<number, number>;
  phaseEndsAt?: number;
  hundredPhaseIndex?: number;
  hundredCycleTask?: Promise<void> | null;
  closing?: boolean;
  retired?: boolean;
  hand?: object | null;
  hundredBankers?: { task?: unknown };
  smartTasks?: ReadonlyMap<unknown, { userId: number; status: string }>;
}
export type HundredCreatedTable = HundredTable & GameTableSeed;
export type HundredContext = Omit<GameContext<HundredTable>, "session" | "runtime"> & {
  session: SeatFundingSession;
  runtime?: { env?: string; userCenterState?: { outgoing: ReadonlyMap<unknown, unknown> } };
};
export type HundredClockContext = Omit<TableContext<HundredTable>, "runtime"> & {
  runtime?: { registry?: { getTable?(id: number, agentId?: number, gameId?: string): unknown } };
};
