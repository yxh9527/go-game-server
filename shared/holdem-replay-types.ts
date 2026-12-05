import type { UserInfo } from "../game-server/src/core/room/member";

/** Settled records may retain older protocol fields. Extra fields are opaque;
 * the formatter only interprets the named replay fields below. */
export interface StoredReplayAction {
  uid?: unknown;
  operate?: unknown;
  operationType?: unknown;
  gameState?: unknown;
  replayOrder?: unknown;
  pot?: unknown;
  bet?: unknown;
  currentBetScore?: unknown;
  roundBetScore?: unknown;
  totalBetScore?: unknown;
  cards?: number[];
  board?: number[];
  [field: string]: unknown;
}
export interface StoredReplayPlayer {
  uid?: unknown;
  score?: unknown;
  userName?: unknown;
  userIcon?: unknown;
  name?: unknown;
  icon?: unknown;
  posName?: unknown;
  pos?: unknown;
  openingPoint?: unknown;
  isWin?: unknown;
  folded?: boolean;
  cards?: number[];
  commonPoker?: number[];
  handPais?: number[];
  cardTypePokers?: number[];
  showCards?: number[] | boolean | null;
  cardTypeId?: unknown;
  cardTypeInfo?: { cardTypeId?: unknown; handCardList?: number[]; pokerEnumList?: string[] };
  userInfo?: {
    uid?: unknown;
    userName?: unknown;
    name?: unknown;
    userIcon?: unknown;
    icon?: unknown;
  };
  operateList?: StoredReplayAction[];
  winInsurance?: unknown;
  insuranceBet?: unknown;
  [field: string]: unknown;
}
export interface StoredReplayHand {
  gameRoomId?: number;
  currentInningNum?: number;
  innerEndTime?: number;
  endTime?: number;
  firstGameList: StoredReplayPlayer[];
  secondGameList?: StoredReplayPlayer[];
  roundEvents?: StoredReplayAction[];
  forceShowCard?: boolean;
  pot?: unknown;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
  playMode?: number;
  [field: string]: unknown;
}
export interface ReplayFormatTable {
  roomId?: number;
  roomType?: number;
  playMode?: number;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
  history?: StoredReplayHand[];
  historyTotalInning?: number;
  forceShowCard?: boolean;
  config?: { id?: string; maxPeople?: unknown };
  criticalFlag?: boolean;
  criticalAnte?: number;
  criticalInterval?: string;
}
export interface ReplayListRequest {
  roomId?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  excellentGame?: unknown;
}
export interface ClientReplayAction extends StoredReplayAction {
  operate: number;
  operationType: number;
}
export interface ClientReplayPlayer {
  uid: number;
  userName: string;
  userIcon: string;
  userInfo: UserInfo & { userName: string; userIcon: string };
  posName: number;
  score: number;
  isWin: boolean;
  cardTypeId: number;
  cardTypePokers: number[];
  handPais: number[];
  showCards: number[];
  cards: number[];
  commonPoker: number[];
  operateList: ClientReplayAction[];
}
export interface ClientReplayHand {
  gameRoomId?: number;
  currentInningNum?: number;
  innerEndTime?: number;
  endTime?: number;
  firstGameList: ClientReplayPlayer[];
  secondGameList: ClientReplayPlayer[];
  playMode?: number;
  initialBet?: number;
}
export interface ReplayList {
  excellentGame: boolean;
  isOfflineData: boolean;
  smallBlind?: number;
  bigBlind?: number;
  initialBet?: number;
  beginNum?: number;
  endNum?: number;
  totalNum: number;
  roomTypeName: string;
  blind: string;
  gameRoomId?: number;
  playBackList: ClientReplayHand[];
}
export interface ReplayInningPlayer {
  uid: number;
  userName: string;
  userIcon: string;
  posName: number;
  score: number;
  isWin: boolean;
  cardTypeId: number;
  handPais: number[];
  showCards: number[];
  cardTypePokers: number[];
  commonPokerList: number[];
  operateList: ClientReplayAction[];
  winInsurance: number;
  insuranceBet: number;
  cardTypeInfo?: { cardTypeId: number; handCardList: number[]; pokerEnumList: string[] };
}
export interface ReplayDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
    gameRoomUnion: { gameRoomId: number; roomId: number; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    memberResults: {
      uid: number;
      pos: number;
      posName: number;
      pais: number[];
      score: number;
      point: number;
      openingPoint: number;
      userInfo: UserInfo & { userName: string; userIcon: string };
    }[];
  }[];
}
