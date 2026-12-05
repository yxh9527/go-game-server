import type { UserCenterReport } from "../../game-server/src/core/history/user-center-report-types";
import type { PanelStatisticsPlayer, PanelAction } from "../../shared/player-panel-types";

/** Resident histories predate the unified reporting hook. Their named fields
 * follow the original game schema; other settlement detail remains opaque. */
export interface DevelopmentHistoryPlayer extends PanelStatisticsPlayer {
  cards?: number[];
  handPais?: number[];
  showCards?: number[];
  ownCards?: number[];
  commonPoker?: number[];
  cardTypeInfo?: { handCardList?: number[] };
  pos?: number;
  posName?: number;
  operateList?: (PanelAction & { cards?: number[] })[];
}
export interface DevelopmentHistoryRow {
  currentInningNum?: number;
  inning?: number;
  currInning?: number;
  innerEndTime?: number;
  createdAt?: number;
  endTime?: number;
  firstGameList?: DevelopmentHistoryPlayer[];
  players?: DevelopmentHistoryPlayer[];
  result?: {
    playerList?: DevelopmentHistoryPlayer[];
    resultList?: DevelopmentHistoryPlayer[];
    [field: string]: unknown;
  };
  personal?: Record<number, Record<string, { realScore?: unknown; betScore?: unknown }>>;
  roundEvents?: PanelAction[];
  playMode?: number;
}
export interface DevelopmentHistoryTable {
  agentId?: number;
  gameId?: string;
  roomId?: number;
  roomType?: number;
  playMode?: number;
  mtt?: unknown;
  history?: DevelopmentHistoryRow[];
  hundredHistory?: DevelopmentHistoryRow[];
  ante?: number;
  smallBlind?: number;
  bigBlind?: number;
}
export interface DevelopmentHistoryRuntime {
  userCenterState?: { records: ReadonlyMap<unknown, UserCenterReport> };
  registry: {
    tables: ReadonlyMap<unknown, DevelopmentHistoryTable>;
    listAgentGameRooms(agentId: number | undefined, gameId: string): DevelopmentHistoryTable[];
  };
}
export interface DevelopmentPanelScope {
  agentId?: number;
  targetId: number;
  currency: string;
  roomType?: number;
}
