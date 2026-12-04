import type { RoomConfig } from "../../../shared/types.ts";
import type { GameContext, TableContext } from "./game-types.ts";
import type { HundredSettings, HundredTable } from "./hundred-types.ts";
import type { SeatFundingSession } from "./seat-funding-types.ts";
import type { HundredSubscriptionRequest } from "./hundred-subscription-types.ts";

export type BairenWays = Record<number, unknown>;
export interface BairenSettings extends HundredSettings {
  kind: "hundred";
  initialWays?(): BairenWays;
}
export interface BairenRules {
  playMode: number;
  gameRoomConfigId: number;
  gameName: string;
  maxBet: number;
  minBet: number;
  betAreaOdds: Readonly<Record<number, number>>;
}
export interface BairenTable extends HundredTable {
  kind: "hundred";
  config: BairenSettings;
  cfg: HundredTable["cfg"] & RoomConfig;
  rules: BairenRules;
  state: number;
  playMode: number;
  totalBetsByArea: Record<number, number>;
  hand: {
    settled?: boolean;
    betReserveFactor?: number;
    areaOdds?: Readonly<Record<number, number>>;
  } | null;
  ways: BairenWays;
  boardTypeStats: Record<string, unknown>;
  typeHistory: unknown[];
  systemInningScore: number;
  systemTodayTotalScore: number;
  cardColor: number;
  phaseEndsAt: number;
}
export interface BairenSession extends SeatFundingSession {
  hundredRoomIds?: Set<number>;
  hundredInRoom?: boolean;
  hundredGameId?: string;
  hundredRoomId?: number;
  gameId?: string;
  inRoom?: boolean;
}
export type BairenContext = Omit<GameContext, "table" | "session"> & {
  table: BairenTable;
  session: BairenSession;
};
export type BairenClockContext = Omit<TableContext, "table"> & { table: BairenTable };
export interface BairenRequest extends HundredSubscriptionRequest {
  currInning?: unknown;
}
export interface BairenSnapshot extends Record<string, unknown> {
  roomType: number;
  roomId: number;
  inning: number;
  state: number;
  points?: number;
  totalBetsByArea: Record<number, number>;
}
/** The shared implementation is strict; concrete hand adapters remain a
 * separate legacy boundary. Keep this caller view tied to actual exports. */
export type BairenEntryEngine = Pick<
  ReturnType<typeof import("./bairen-engine.ts").createBairenEngine>,
  | "PHASE"
  | "configuredOdds"
  | "roomSnapshot"
  | "acceptBet"
  | "historyDetail"
  | "historyList"
  | "tick"
>;
export type BairenRulesForRoom<TConfig extends BairenSettings = BairenSettings> = (
  row: RoomConfig,
  config: TConfig,
) => BairenRules;
