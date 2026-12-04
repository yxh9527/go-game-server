import type { GameContext, TableContext } from "../../core/game-types.ts";
import type { HoldemTable } from "./types.ts";
import type { SeatRoomInfo } from "../../core/seat-protocol-types.ts";
import type { dzpkParams } from "./engine.ts";
import type { SeatCreationState } from "../../core/room-types.ts";

export interface HoldemTournamentClock {
  pauseRequested?: boolean;
  waitingIndex?: number;
  pauseAt?: number;
  delayMs?: number;
  autoPauseIndex?: number;
  restUntil?: number;
}
export interface HoldemTournamentConfig {
  name?: string;
  lateLevel?: number;
  rebuyLimit?: number;
  startedAt?: number;
  levels: {
    min: number;
    max: number;
    bet: number;
    interval: number;
    type?: number;
    level?: number;
  }[];
}
export interface HoldemTournamentView {
  id: number;
  config: HoldemTournamentConfig;
  clock?: HoldemTournamentClock;
  level?: number;
  reentries?: Map<number, number>;
  finalResults?: Map<number, unknown>;
}
export interface HoldemEntryTable extends HoldemTable, Omit<SeatCreationState, keyof HoldemTable> {
  mtt?: HoldemTournamentView;
}
export interface HoldemRoomInfo extends SeatRoomInfo {
  playMode: number;
  dzpk: ReturnType<typeof dzpkParams>;
}
export type HoldemGameContext = Omit<GameContext, "table"> & { table: HoldemEntryTable };
export type HoldemTableContext = Omit<TableContext, "table"> & { table: HoldemEntryTable };
export interface HoldemMessage {
  uid?: unknown;
  operation?: unknown;
  operationData?: unknown;
  card?: unknown;
  isShow?: unknown;
  tipsListStr?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  [field: string]: unknown;
}
/** Only the existing blind display/clock facade is used here. Its internal
 * match orchestration is a separate migration boundary. */
export interface HoldemBlindExports {
  blindAt(
    config: HoldemTournamentConfig,
    at: number,
    clock?: HoldemTournamentClock,
  ): {
    index: number;
    smallBlind: number;
    bigBlind: number;
    ante: number;
    nextSmallBlind: number;
    nextBigBlind: number;
    nextAnte: number;
    currentBlindLv: number;
    nextUpBlindTime: number;
    nextBlindAt: number;
    isStopIncrBlind: boolean;
    resting: boolean;
    automaticPause: boolean;
  };
  tournamentRestSeconds(clock: HoldemTournamentClock, at?: number): number;
}
