import type {
  PanelResult,
  PanelHandRecord,
  PanelEnd,
  PanelStatistics,
  PanelStatisticsRecord,
  PlayerNote,
} from "../../../../shared/player-panel-types";
import type { RoomPerson, RoomStatsHand, RoomPlayerStats } from "../room/types";

export type {
  PanelProfile,
  PanelResult,
  PanelHandRecord,
  PokerPanelRow,
  PanelEnd,
} from "../../../../shared/player-panel-types";



export interface PanelBehaviorCounts {
  total: number;
  known: number;
  voluntary: number;
  raised: number;
}

export interface PlayerPanelProjection {
  roomName: string;
  source: "reports" | "hands";
  privateCardCount?: number;
  boardCardCount?: number;
  captureEnd?(result: unknown): PanelEnd;
  dealerResults?(table: RoomPanelTable): readonly unknown[];
  finishRow?(row: NativePanelRow, record: PanelHandRecord): void;
  joinRate?: boolean;
  raiseRate?: boolean;
  behavior?(totals: BackendPanelTotals, counts: PanelBehaviorCounts): PanelEffectiveTotals;
}
export type PlayerPanelDirectory = Readonly<Partial<Record<number, PlayerPanelProjection>>>;

export interface PanelParticipant extends RoomPerson {
  member?: RoomPerson;
}
export interface PanelHand extends RoomStatsHand {
  board?: readonly unknown[];
  participants?: PanelParticipant[];
  players?: PanelParticipant[];
  actionList?: { banker?: boolean; handResults?: readonly unknown[] }[];
}
export interface RoomPanelPlayer extends PanelResult {
  uid: number;
  score: number;
  userName: unknown;
  userIcon: unknown;
  handPais: unknown[];
  showCards: unknown[];
}

export interface RoomPanelHand extends PanelHandRecord {
  roomId: number;
  roomType: number;
  playMode: number;
  inning: number;
  endedAt: number;
  players: RoomPanelPlayer[];
  commonCards: unknown[];
  end: PanelEnd;
  dealerResults: readonly unknown[];
}
export interface RoomPanelTable {
  roomId?: number;
  roomType?: number;
  playMode?: number;
  currentInning?: number;
  mtt?: unknown;
  members?: RoomPerson[];
  hand?: PanelHand | null;
  playerPanelHands?: Map<number, RoomPanelHand>;
}
export interface PanelDisplayPlayer extends PanelResult {
  uid: number;
  name?: unknown;
  icon?: unknown;
  userName?: unknown;
  userIcon?: unknown;
  handPais?: unknown[];
  cardList?: unknown[];
  isBanker?: boolean;
}
export interface NativePanelRow {
  gameRoomId?: number;
  currInning?: number;
  currentInningNum?: number;
  roomType: number;
  playMode: number;
  endTime?: number;
  innerEndTime?: number;
  ownScore?: number;
  effectiveBet: number;
  innerPlayerList: PanelDisplayPlayer[];
  firstGameList: string;
  gameEndData?: string;
}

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
