import type { HistoryRuntime } from "./history-types.ts";
import type {
  ReplayFormatTable,
  ReplayListRequest,
  StoredReplayAction,
  StoredReplayHand,
  StoredReplayPlayer,
  ReplayList,
  ReplayDetail,
} from "./holdem-replay-types.ts";

export interface ReplayCaptureSeat {
  uid?: number;
  name?: unknown;
  icon?: unknown;
  pos?: number;
  posName?: number;
  openingPoint?: number;
  hole?: number[];
}
export interface ReplayCaptureHand {
  board?: number[];
  participants?: ReplayCaptureSeat[];
  statsPlayers?: ReplayCaptureSeat[];
  pot?: number;
  replayActions?: StoredReplayAction[];
  replayEvents?: StoredReplayAction[];
  initialBet?: number;
  playMode?: number;
}
export interface DevelopmentReplayHand extends ReplayCaptureHand {
  board: number[];
  replayActions: StoredReplayAction[];
  replayEvents: StoredReplayAction[];
}
export interface ReplayCaptureTable extends ReplayFormatTable {
  members?: ReplayCaptureSeat[];
  currentInning?: number;
}
export interface ReplayCaptureResult {
  uid?: number;
  score?: number;
  isWin?: boolean;
  showCards?: number[];
  cardTypeId?: number;
  cardTypeInfo?: StoredReplayPlayer["cardTypeInfo"];
}
export interface ReplayAccount {
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
}
export interface ReplayQueryRequest extends ReplayListRequest {
  gameRoomId?: unknown;
  inningNum?: unknown;
  roomType?: unknown;
  roomCreatedAt?: unknown;
}
/** The history transport validates the records container. These fields belong
 * to the original settlement schema, before account/room/inning matching. */
export interface ReplaySourceRecord {
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  roomId?: unknown;
  roomType?: unknown;
  inning?: unknown;
  playMode?: number;
  room?: { smallBlind?: number; bigBlind?: number; initialBet?: number };
  detail?: { replay?: StoredReplayHand };
}
export interface AuthorizedReplayRecord extends ReplaySourceRecord {
  detail: { replay: StoredReplayHand };
}
export type ReplayQueryResult = ReplayList | ReplayDetail | null;
export interface ReplayReadState {
  pending: Map<string, Promise<ReplayQueryResult>>;
}
export interface ReplayReadRuntime extends HistoryRuntime {
  holdemReplayReads?: ReplayReadState;
}
