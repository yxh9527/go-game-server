import type {
  PanelStatistics,
  PanelStatisticsRecord,
  PlayerNote,
} from "../../../shared/player-panel-types.ts";
import type { RoomPanelTable, PanelParticipant } from "./player-panel-types.ts";
import type { RoomPerson, RoomPlayerStats } from "./room-types.ts";

export interface PanelScope {
  agentId: number;
  userId: number;
  targetId: number;
  currency: string;
}
export interface PanelSession {
  userId?: number;
  agentId?: number;
  roomId?: number;
  gameId?: string;
  currency?: string;
  authenticated?: boolean;
  superseded?: boolean;
  inRoom?: boolean;
  playerPanelNotes?: Map<number, PlayerNote>;
}
export interface MemoryPlayerNotes {
  get(scope: PanelScope): Promise<PlayerNote>;
  set(scope: PanelScope, patch: PlayerNote): Promise<PlayerNote>;
  quota(scope: PanelScope): Promise<number>;
  consume(scope: PanelScope): Promise<number>;
}
export interface MemoryPlayerNotesExports {
  createMemoryPlayerNotes(): MemoryPlayerNotes;
}
export type RobotPanelStats = Pick<
  PanelStatistics,
  | "totalHands"
  | "flipManualBetPercent"
  | "joinPercent"
  | "tableJoinPercent"
  | "todayScore"
  | "oneWeekScore"
> & {
  userFillingRate: {
    flip3BetRate: number;
    flip3BetNum: number;
    flip4BetRate: number;
    flip4BetNum: number;
  };
  tableMateRateList?: PanelStatistics["tableMateRateList"];
};
export interface PanelServiceTable extends RoomPanelTable {
  agentId?: number;
  gameId?: string;
  cfg?: { game_room_config_id?: number; ban_emoji?: unknown };
  banEmoji?: unknown;
  observers?: RoomPerson[];
  roomFeatures?: { players?: Map<number, RoomPlayerStats> };
  playerPanelBots?: Map<number, RobotPanelStats>;
  ante?: number;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
}
export interface PanelServiceMember extends RoomPerson {
  member?: RoomPerson;
}
export interface PanelServiceRecord extends PanelStatisticsRecord {
  roomId?: number;
  roomType?: number;
  inning?: number;
  userId?: number;
  commonCards?: readonly unknown[];
  detail?: NonNullable<PanelStatisticsRecord["detail"]> & { gameEndData?: unknown };
}
export type BackendTotalKey =
  | "totalHands"
  | "effectiveBetHands"
  | "effectiveBetHandPercent"
  | "netWinHands"
  | "winPercent"
  | "behaviorHands"
  | "voluntaryHands"
  | "raisedHands"
  | "tableHands"
  | "tableBehaviorHands"
  | "tableVoluntaryHands"
  | "doubleHands"
  | "splitHands"
  | "insuranceBuyHands"
  | "clientArrangementHands"
  | "extendedArrangementHands"
  | "clientDiscardHands"
  | "serverDiscardHands"
  | "betOpportunityHands"
  | "aboveMinimumBetHands"
  | "manualGrabHands"
  | "positiveGrabHands";
export type BackendPanelTotals = Partial<Record<BackendTotalKey, unknown>>;
export interface PanelEffectiveTotals extends Partial<PanelStatistics> {
  effectiveBetHands?: number;
  effectiveBetHandPercent?: number;
  behaviorHands?: number;
  voluntaryHands?: number;
  raisedHands?: number;
}
export interface PanelReadResult {
  records: PanelServiceRecord[];
  complete?: boolean;
  statistics?: PanelEffectiveTotals;
  paged?: boolean;
  total?: number;
  score?: number;
  totalScore?: number;
}
export interface PanelLifetimeResult {
  records?: PanelServiceRecord[];
  complete?: boolean;
  statistics?: BackendPanelTotals;
}
export interface PanelHistoryQuery {
  userId: number;
  agentId?: number;
  currency: string;
  kind: "hands";
  roomType?: number;
  roomId: number;
  inning: number;
  page: number;
  size: number;
  startTime: number;
  endTime: number;
  sortDesc: boolean;
}
export interface PanelGateway {
  playerPanel(action: "noteGet", scope: PanelScope): Promise<PlayerNote>;
  playerPanel(action: "noteSet", scope: PanelScope & { patch: PlayerNote }): Promise<PlayerNote>;
  playerPanel(
    action: "quota" | "gift",
    scope: PanelScope & { propId?: number },
  ): Promise<{ remaining: number }>;
  playerPanel(
    action: "read",
    scope: PanelScope & { roomId?: number; roomType?: number },
  ): Promise<PanelLifetimeResult>;
  playerPanel(
    action: "records",
    scope: PanelScope & { roomId?: number; page: number; size: number },
  ): Promise<PanelReadResult>;
}
export interface PanelRuntime {
  env?: string;
  gateway?: unknown;
  rpc?: { gateway?: unknown };
  playerPanelLocalNotes?: MemoryPlayerNotes;
}
export interface DevelopmentPanelExports {
  localPlayerPanelRecords(
    runtime: object,
    scope: { agentId?: number; targetId: number; currency: string; roomType?: number },
  ): PanelServiceRecord[];
}
export interface PanelRemarkRequest {
  targetId?: unknown;
  remark?: unknown;
  remarkMessage?: unknown;
  mark?: unknown;
}
export interface PanelGiftRequest {
  type?: unknown;
  sendUid?: unknown;
  content?: { toId?: unknown; propId?: unknown };
}
// The service sees both direct seats and per-hand participant wrappers.
export type PanelSeatParticipant = PanelParticipant;
