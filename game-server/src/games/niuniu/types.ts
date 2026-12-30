import type { RoomConfig } from "../../../../shared/types";
import type { GameContext, TableContext } from "../../core/game-types";
import type { SeatDisplayMember } from "../../core/room/member";
import type { NiuHand } from "./hand";
import type { roomRules } from "./config";
import type { SeatCreationState } from "../../core/room/types";
import type { SeatRoomInfo } from "../../core/seat/types";
import type { NiuniuGame } from "./NiuniuGame";

export type NiuniuRoomRules = ReturnType<typeof roomRules>;
export type NiuniuStage = "grab" | "banker" | "bet" | "show";
export interface NiuniuAutoRequest {
  specialGrabBank: number;
  tenGrabBank: number;
  specialMultiple: number;
  tenMultiple: number;
  stopLoseAmt?: number | null;
  stopWinAmt?: number | null;
}
export interface NiuniuAuto extends NiuniuAutoRequest {
  status: 0 | 1;
  startPoint: number;
  // Echo native request extensions without losing the types of known fields.
  [field: string]: unknown;
}
export interface NiuniuMember extends SeatDisplayMember {
  uid: number;
  pos: number;
  point: number;
  bot?: boolean;
  pendingDeparture?: boolean;
  standAfterRound?: boolean;
  niuniuAuto?: NiuniuAuto;
}
export interface NiuniuPlayer {
  uid: number;
  pos: number;
  name?: unknown;
  icon?: unknown;
  bot?: boolean;
  member: NiuniuMember;
  hole: number[];
  openingPoint: number;
  grab: number | null;
  bet: number | null;
  shown: boolean;
  combined: boolean;
  result: NiuHand;
  manualGrab?: boolean;
  manualBet?: boolean;
  aboveMinimumBet?: boolean;
}
export interface NiuniuHand {
  rules: NiuniuRoomRules;
  behaviorVersion: number;
  stage: NiuniuStage;
  deck: number[];
  cutCardIndex?: number;
  laiZi: number;
  players: NiuniuPlayer[];
  bankerUid: number;
  bankerMultiple: number;
  pot: number;
  viewers: Set<number>;
  deadline: number;
  earliest: number;
  botActAt: number;
  settled?: boolean;
  controlTask?: Promise<void> | null;
  /** SEAT_NET finance round fields (hand === AuthorityRound). */
  lotterySeatBooks?: Map<number, { session?: unknown; member?: unknown }>;
  seatLiabilityReservationId?: string;
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
  statsPlayers?: NiuniuPlayer[];
}
/** Engine-owned state, independent of the legacy RoomState extension index. */
export interface NiuniuTable {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: number;
  cfg?: RoomConfig;
  members: NiuniuMember[];
  observers?: { uid: number }[];
  roomRules: NiuniuRoomRules;
  ante: number;
  playMode: number;
  currentInning: number;
  phase: string;
  hand?: NiuniuHand | null;
  closing?: boolean;
  startAt?: number;
  history?: NiuniuHistoryRow[];
}
export type NiuniuCreatedTable = NiuniuTable & SeatCreationState;
export type NiuniuRoomInfo = SeatRoomInfo & ReturnType<NiuniuGame["extraRoomInfo"]>;
export interface NiuniuSession {
  userId?: number;
  ws?: unknown;
  niuniuHydrateUntil?: number;
}
export interface NiuniuIO {
  env?: string;
  wallet?: unknown;
  log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  broadcast(messageId: number, payload?: unknown): void;
  send?(socket: unknown, messageId: number, payload?: unknown): void;
  sendUser?(userId: number, messageId: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: NiuniuSession) => void): void;
  sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean } | undefined;
}
export type NiuniuGameContext = Omit<GameContext, "table"> & { table: NiuniuTable };
export type NiuniuTableContext = Omit<TableContext, "table"> & { table: NiuniuTable };
export interface NiuniuInfo {
  playerId: number;
  cardList: number[];
  niuJi: number;
  niuType: number;
  belv: number;
  cardType: string;
  qilaiCardType: string;
  combinationsCard: number[];
  handCardListWithLaiZi: number[];
}
export interface NiuniuSettlement extends NiuniuInfo {
  tax?: number;
  uid: number;
  pos: number;
  handPais: number[];
  showCards: number[];
  banker: boolean;
  grabBankerPoint: number;
  raiseMultiple: number;
  multipleAnte: number;
  xiaZhuData: number;
  insurance: number;
  score: number;
  point: number;
}
export interface NiuniuHistoryPlayer extends NiuniuSettlement {
  userName: string;
  userIcon: string;
  seeCardNo: number;
  posType: number;
  cardTypePokers: number[];
}
export interface NiuniuHistoryRow {
  inning: number;
  createdAt: number;
  wildCardSpriteVersion?: number;
  viewers: number[];
  seeCardNo: number;
  players: NiuniuHistoryPlayer[];
}
export interface NiuniuHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  inningNum?: unknown;
}
export interface NiuniuHistoryPayload {
  gameRoomId: number;
  roomTypeName: string;
  ante: number;
  seeCardNo?: number;
  blind: string;
  totalNum: number;
  dataInfo: {
    seeCardNo?: number;
    currentInningNum: number;
    firstGameList: NiuniuHistoryPlayer[];
    playMode?: number;
    endTime?: number;
    reportMsg?: { reportFree: number; bigBlind: number; innerReport: boolean; playerList: never[] };
  };
}
export interface NiuniuHistoryAdapter {
  record(table: NiuniuTable, hand: NiuniuHand, results: readonly NiuniuSettlement[]): void;
  query(
    table: NiuniuTable,
    body: NiuniuHistoryRequest,
    uid: number | undefined,
  ): NiuniuHistoryPayload;
}
