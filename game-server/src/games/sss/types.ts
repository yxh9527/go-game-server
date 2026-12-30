import type { RoomConfig } from "../../../../shared/types";
import type { GameContext, TableContext } from "../../core/game-types";
import type { SeatDisplayMember } from "../../core/room/member";
import type { Arrangement, HandResult, SpecialHand } from "./hand";
import type { roomRules } from "./config";
import type { SeatCreationState } from "../../core/room/types";
import type { SeatRoomInfo } from "../../core/seat/types";
import type { SssGame } from "./SssGame";

export type SssRules = ReturnType<typeof roomRules>;
export interface SssPlan {
  front: number[];
  middle: number[];
  back: number[];
}
export interface SssMember extends SeatDisplayMember {
  uid: number;
  pos: number;
  point: number;
  bot?: boolean;
  pendingDeparture?: boolean;
  standAfterRound?: boolean;
}
export interface SssPlayer {
  uid: number;
  pos: number;
  name?: unknown;
  icon?: unknown;
  bot?: boolean;
  member: SssMember;
  hole: number[];
  openingPoint: number;
  options: Arrangement[];
  result: HandResult | null;
  front?: number[];
  middle?: number[];
  back?: number[];
  deadline: number;
  extensionsLeft: number;
  arrangementExtensions: number;
  actAt: number;
  clientSubmittedArrangement?: boolean;
}
export type ArrangedSssPlayer = SssPlayer & SssPlan & { result: HandResult };
export interface SssHand {
  rules: SssRules;
  behaviorVersion: number;
  deck: number[];
  cutCardIndex?: number;
  players: SssPlayer[];
  settled: boolean;
  deadline: number;
  earliest: number;
  viewers: Set<number>;
  comparison?: SssComparison;
  results?: SssSettlement[];
  pot?: number;
  controlTask?: Promise<void> | null;
  /** SEAT_NET finance round fields (hand === AuthorityRound). */
  lotterySeatBooks?: Map<number, { session?: unknown; member?: unknown }>;
  seatLiabilityReservationId?: string;
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
  statsPlayers?: SssPlayer[];
}
/** Concrete room state used by engine operations; no any extension index. */
export interface SssTable {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: number;
  cfg?: RoomConfig;
  members: SssMember[];
  observers?: { uid: number }[];
  roomRules: SssRules;
  ante: number;
  playMode: number;
  currentInning: number;
  phase: string;
  hand?: SssHand | null;
  startAt?: number;
  history?: SssHistoryRow[];
}
export type SssCreatedTable = SssTable & SeatCreationState;
export type SssRoomInfo = SeatRoomInfo & ReturnType<SssGame["extraRoomInfo"]>;
export interface SssSession {
  userId?: number;
  ws?: unknown;
}
export interface SssIO {
  env?: string;
  wallet?: unknown;
  log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  broadcast(messageId: number, payload?: unknown): void;
  send?(socket: unknown, messageId: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: SssSession) => void): void;
  sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean } | undefined;
}
export type SssGameContext = Omit<GameContext, "table"> & { table: SssTable };
export type SssTableContext = Omit<TableContext, "table"> & { table: SssTable };
export interface SssArrangeRequest {
  front?: unknown;
  middle?: unknown;
  back?: unknown;
}
export interface SssPairResult {
  player1Score: number;
  player2Score: number;
  frontWin: boolean;
  middleWin: boolean;
  backWin: boolean;
  frontWater: number;
  middleWater: number;
  backWater: number;
  specialWater: number;
  totalWater: number;
  hasHorseCard: boolean;
  player1Scoop: boolean;
  player2Scoop: boolean;
  isScoop: boolean;
  isScooped: boolean;
}
export interface SssPlayerStats {
  frontTotalWater: number;
  middleTotalWater: number;
  backTotalWater: number;
  totalWater: number;
  score: number;
  hasHomeRun: boolean;
}
export interface SssComparison {
  compareResults: Record<number, Record<number, SssPairResult>>;
  playerResults: Record<number, HandResult>;
  playerStatsMap: Record<number, SssPlayerStats>;
  totalWaterMap: Record<number, number>;
  scoreMap: Record<number, number>;
  scoopRelations: [number, number, number, number][];
  homeRunPlayerIds: number[];
  specialResults: { playerId: number; specialScore: Record<number, number> }[];
}
export interface SssDealRow {
  uid: number;
  pos: number;
  tuoguanStatus: boolean;
  hasArranged: boolean;
  arrangedLastTime: number;
  arrangedCount: number;
  cardList: number[] | null;
  handPais: number[] | null;
  arrangementOptions: (SssPlan & { specialType?: SpecialHand })[] | null;
  frontCards?: number[];
  middleCards?: number[];
  backCards?: number[];
  horseCardPosition: number;
  horseCardPositionIndex: number;
  evalResult?: HandResult | null;
}
export interface SssSettlement {
  tax?: number;
  uid: number;
  pos: number;
  point: number;
  score: number;
  xiaZhuData: number;
  handPais: number[];
  showCards: number[];
  frontCards: number[];
  middleCards: number[];
  backCards: number[];
  evalResult: HandResult;
  totalWater: number;
}
export interface SssHistoryPlayer extends SssSettlement {
  userName: string;
  userIcon: string;
}
export interface SssHistoryRow {
  inning: number;
  createdAt: number;
  viewers: number[];
  players: SssHistoryPlayer[];
  comparison?: SssComparison;
}
export interface SssHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  beginNum?: unknown;
  inningNum?: unknown;
}
export interface SssHistoryPayload {
  gameRoomId: number;
  roomTypeName: string;
  ante: number;
  blind: string;
  totalNum: number;
  dataInfo: {
    currentInningNum: number;
    firstGameList: SssHistoryPlayer[];
    compareResult?: SssComparison;
    horseCardPosition: number;
    playMode: number;
    endTime: number;
    reportMsg: { reportFree: number; bigBlind: number; innerReport: boolean; playerList: never[] };
  } | null;
}
export interface SssHistoryAdapter {
  record(table: SssTable, hand: SssHand, results: readonly SssSettlement[]): void;
  query(table: SssTable, body: SssHistoryRequest, uid: number | undefined): SssHistoryPayload;
}
