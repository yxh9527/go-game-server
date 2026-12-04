import type { HistoryRuntime } from "./history-types.ts";
import type {
  BehaviorHandEvidence,
  BehaviorPlayerEvidence,
  BlackjackBehavior,
  SeatBehavior,
  ArrangementBehavior,
  DiscardBehavior,
} from "./player-panel-types.ts";

/** Named fields are interpreted by this adapter; other game settlement fields
 * remain opaque and are copied using the existing stored schema. */
export interface NativeHistoryPlayer {
  uid?: number;
  pos?: number;
  posName?: number | string;
  score?: number;
  banker?: boolean;
  openingPoint?: number;
  userName?: unknown;
  name?: unknown;
  userIcon?: unknown;
  icon?: unknown;
  userInfo?: { name?: unknown; [field: string]: unknown };
  handPais?: number[];
  handCards?: number[];
  cardTypePokers?: number[];
  operateList?: NativeHistoryAction[];
  showCards?: unknown;
  insuranceAmount?: number;
  insuranceBet?: number;
  insuranceProfit?: number;
  handResults?: unknown;
  seeCardNo?: unknown;
  posType?: number;
  handCardListWithLaiZi?: unknown;
  flowerFan?: unknown;
  gangFan?: unknown;
  [field: string]: unknown;
}
export interface NativeHistoryAction {
  uid?: unknown;
  cards?: unknown;
  hole?: unknown;
  handCards?: unknown;
  operationType?: unknown;
  operate?: unknown;
  gameState?: unknown;
  bet?: unknown;
  [field: string]: unknown;
}
export interface NativeHistoryRules {
  seeCardNo?: unknown;
  maxPeople?: number;
}
export interface NativeHistoryParticipant extends BehaviorPlayerEvidence {
  openingPoint?: number;
}
export interface NativeCaptureHand extends BehaviorHandEvidence {
  players?: NativeHistoryParticipant[];
  participants?: NativeHistoryParticipant[];
  pot?: number;
  events?: NativeHistoryAction[];
  comparison?: unknown;
  rules?: NativeHistoryRules;
  bankerPos?: number;
  actionList?: { banker?: boolean; handResults?: unknown }[];
  bankers?: {
    bankerType: number;
    uid?: number;
    entry: { name?: unknown; icon?: unknown; proportion?: number };
    score?: number;
  }[];
}
export interface NativeCaptureTable {
  roomId?: number;
  roomType?: number;
  currentInning?: number;
  playMode?: number;
  ante?: number;
  forceShowCard?: boolean;
  roomRules?: NativeHistoryRules;
}
export interface NativePublicResult {
  resultList?: NativeHistoryPlayer[];
  winUid?: number;
  [field: string]: unknown;
}
export interface NativeHistoryRow {
  gameRoomId?: number;
  currentInningNum?: number;
  innerEndTime?: number;
  endTime?: number;
  firstGameList: NativeHistoryPlayer[];
  secondGameList?: NativeHistoryPlayer[];
  currentInningJoin?: boolean;
  pot?: number;
  insurance?: number;
  collect?: boolean;
  excellentGame?: boolean;
  reportMsg?: unknown;
  compareResult?: unknown;
  horseCardPosition?: number;
  playMode?: number;
  seeCardNo?: unknown;
  playerList?: NativeHistoryPlayer[];
  flowerFan?: Record<string, unknown>;
  gangFan?: Record<string, unknown>;
  bankerSettles?: unknown;
  [field: string]: unknown;
}
export interface NativeHistorySnapshot {
  row: NativeHistoryRow;
  config?: Record<string, unknown>;
  events?: NativeHistoryAction[];
  ante?: unknown;
  forceShowCard?: boolean;
  finalOnly?: boolean;
  blackjackBehavior?: BlackjackBehavior & { version: number; playerId: number };
  seatChoiceBehavior?: SeatBehavior & { version: number; playerId: number };
  arrangementBehavior?: ArrangementBehavior & { version: number; playerId: number };
  mahjongBehavior?: DiscardBehavior & { version: number; playerId: number };
}
export interface NativeHistoryRecord {
  userId?: number;
  agentId?: number;
  currency?: string;
  roomId: number;
  roomType: number;
  inning: number;
  endedAt: number;
  playMode?: number;
  room?: { ante?: unknown; seeCardNo?: unknown };
  detail: Record<string, unknown>;
}
export type NativeHistoryRecords = NativeHistoryRecord[] & { totalInning?: number };
export interface NativeHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  inningNum?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  excellentGame?: unknown;
}
export interface NativeHistoryContext {
  table: NativeCaptureTable & { agentId?: number; createdAt?: number };
  session?: { userId?: number; agentId?: number; currency?: string };
  runtime?: HistoryRuntime;
}
