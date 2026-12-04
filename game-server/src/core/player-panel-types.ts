import type {
  PanelProfile,
  PanelResult,
  PanelHandRecord,
  PanelEnd,
} from "../../../shared/player-panel-types.ts";
export type {
  PanelProfile,
  PanelResult,
  PanelHandRecord,
  PokerPanelRow,
  PanelEnd,
} from "../../../shared/player-panel-types.ts";
import type { RoomPerson, RoomStatsHand } from "./room-types.ts";
export interface PanelParticipant extends RoomPerson {
  member?: RoomPerson;
}
export interface PanelHand extends RoomStatsHand {
  board?: readonly unknown[];
  participants?: PanelParticipant[];
  players?: PanelParticipant[];
  actionList?: { banker?: boolean; handResults?: readonly unknown[] }[];
}
export interface LegacyPanelHand {
  currentInningNum?: unknown;
  inning?: unknown;
  firstGameList?: unknown;
  players?: unknown;
  result?: PanelEnd & { resultList?: unknown };
  innerEndTime?: unknown;
  createdAt?: unknown;
  time?: unknown;
  commonCards?: unknown;
  profiles?: PanelProfile[];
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
  history?: LegacyPanelHand[];
  mahjongHistory?: LegacyPanelHand[];
  playerPanelHands?: Map<number, RoomPanelHand>;
}
export interface PanelSnapshotOptions {
  inning?: number;
  endedAt?: number;
  board?: unknown;
  publicResult?: unknown;
  profiles?: readonly PanelProfile[];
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
