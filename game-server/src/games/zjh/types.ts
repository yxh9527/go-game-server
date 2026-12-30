import type { GameContext, TableContext } from "../../core/game-types";
import type { SeatDisplayMember, UserInfo } from "../../core/room/member";
import type { roomRules } from "./config";
import type { zjhConf } from "./engine";
import type { extraRoomInfo } from "./engine";
import type { SeatCreationState } from "../../core/room/types";
import type { SeatRoomInfo } from "../../core/seat/types";

export type ZjhRoomRules = ReturnType<typeof roomRules>;
export type ZjhConfiguration = ReturnType<typeof zjhConf>;
export type ZjhConfigRow = Record<string, unknown> & {
  game_room_config_id?: number;
  name?: string;
};
export interface ZjhSeat extends SeatDisplayMember {
  uid: number;
  pos: number;
  point: number;
  bot?: boolean;
  pendingDeparture?: boolean;
  standAfterRound?: boolean;
  hole?: number[];
  looked?: boolean;
  publicCards?: boolean;
  followAlways?: boolean;
}
export interface ZjhObserver extends SeatDisplayMember {
  uid: number;
  bot?: boolean;
}
/** These are the same mutable seats, initialized for the current hand. */
export interface ZjhPlayer extends ZjhSeat {
  dealer: boolean;
  folded: boolean;
  looked: boolean;
  hole: number[];
  streetBet: number;
  totalBet: number;
  lastOperation: number;
  openingPoint: number;
  selectedShow: number[];
  followAlways: boolean;
  preFold: boolean;
  blindBet: number;
  seenBet: number;
  publicCards: boolean;
}
export interface ZjhEvent {
  uid: number;
  currentBetScore: number;
  totalBetScore: number;
  totalBetScoreMen: number;
  totalBetScoreNotMen: number;
  operation: number;
  point: number;
  pot: number;
  operationType: number;
  currentRounds: number;
  gameState: number;
  bet: number;
  roundBetScore: number;
  targetUid?: number;
  winUid?: number;
  target?: number;
  winner?: number;
  isLast?: boolean;
  nickName?: unknown;
  name?: unknown;
}
export interface ZjhHand {
  participants?: ZjhPlayer[];
  statsPlayers?: ZjhPlayer[];
  deck: number[];
  cutCardIndex?: number;
  deckPos: number;
  pot: number;
  currentBet: number;
  round: number;
  actorUid: number;
  acted: Set<number>;
  bankerId: number;
  firstUid: number;
  events: ZjhEvent[];
  viewers: Set<number>;
  deadline?: number;
  botActAt?: number;
  settled?: boolean;
  controlTask?: Promise<void> | null;
  advanceAfterDeparture?: number;
  comparisonPause?: { fromUid: number; until: number };
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
}
export interface ZjhTable {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: number;
  cfg?: ZjhConfigRow;
  members: ZjhSeat[];
  observers?: ZjhObserver[];
  roomRules?: ZjhRoomRules;
  ante: number;
  carryMin: number;
  playMode: number;
  maxRounds: number;
  betTime: number;
  forceShowCard: boolean;
  forceShowType?: number;
  roomClassification?: number;
  phase: string;
  roomState?: number;
  currentInning: number;
  dealerPos: number;
  hand?: ZjhHand | null;
  closing?: boolean;
  startAt?: number;
  history?: ZjhHistoryRow[];
}
export type ZjhCreatedTable = ZjhTable & SeatCreationState;
export type ZjhRoomInfo = SeatRoomInfo & ReturnType<typeof extraRoomInfo>;
export interface ZjhSession {
  userId?: number;
  currency?: string;
  bot?: boolean;
  ws?: unknown;
}
export interface ZjhIO {
  env?: string;
  wallet?: unknown;
  log?: {
    warn?(...args: unknown[]): void;
    error?(...args: unknown[]): void;
    info?(...args: unknown[]): void;
  };
  broadcast(messageId: number, payload?: unknown): void;
  send?(socket: unknown, messageId: number, payload?: unknown): void;
  sendUser?(userId: number, messageId: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: ZjhSession) => void): void;
  sessionFor?(userId: number): ZjhSession | undefined;
}
export type ZjhGameContext = Omit<GameContext, "table"> & { table: ZjhTable };
export type ZjhTableContext = Omit<TableContext, "table"> & { table: ZjhTable };
export interface ZjhActionRequest {
  uid?: unknown;
  operation?: unknown;
  operationData?: unknown;
  targetUid?: unknown;
}
export interface ZjhShowRequest {
  card?: unknown;
  isShow?: unknown;
}
export interface ZjhOption {
  operation: number;
  data: { score: number; isEnable: boolean };
}
export interface ZjhSettlement {
  tax?: number;
  uid: number;
  name: string;
  icon: string;
  pos: number;
  banker: boolean;
  xiaZhuData: number;
  score: number;
  point: number;
  isWin: boolean;
  handPais: number[];
  showCards: number[];
  cardTypeId: number;
  playerStatus: number;
  secondCardTypeId: number;
  insuranceBet: number;
  insuranceProfit: number;
  winInsurance: number;
  raiseMultiple: number;
  multipleAnte: number;
  totalScore: number;
  finallyScore: number;
  take: number;
}
export interface ZjhArchivedPlayer extends ZjhSettlement {
  openingPoint: number;
  userInfo: UserInfo;
  ownCards: number[];
}
export type ZjhHistoryPlayer = Omit<ZjhArchivedPlayer, "ownCards"> & {
  userName: string;
  userIcon: string;
  posName: number;
  posType: number;
  cardTypePokers: number[];
  totalInsuranceAmount: number;
  winInsuranceScore: number;
  operateList: (
    | { operate: number; gameState: number; cards: number[]; bet: number }
    | (ZjhEvent & { operate: number })
  )[];
};
export interface ZjhHistoryRow {
  currentInningNum: number;
  gameRoomId: number;
  innerEndTime: number;
  pot: number;
  conf: ZjhConfiguration;
  viewers: number[];
  events: ZjhEvent[];
  players: ZjhArchivedPlayer[];
}
export interface ZjhHistoryRequest {
  gameRoomId?: unknown;
  inningNum?: unknown;
  roomId?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  excellentGame?: unknown;
}
export interface ZjhHistoryPayload {
  gameRoomId: number;
  roomTypeName: string;
  isOfflineData: boolean;
  excellentGame?: boolean;
  blind: string;
  beginNum: number;
  endNum: number;
  totalNum: number;
  playBackList: {
    gameRoomId: number;
    currentInningNum: number;
    pot: number;
    innerEndTime: number;
    insurance: number;
    collect: boolean;
    excellentGame: boolean;
    currentInningJoin: boolean;
    reportMsg: { reportFree: number; bigBlind: number; innerReport: boolean; playerList: never[] };
    firstGameList: ZjhHistoryPlayer[];
    secondGameList: never[];
  }[];
}
export interface ZjhHistoryDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
    pot?: number;
    gameRoomUnion: { gameRoomId: number; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    memberResults: {
      uid: number;
      pos: number;
      userInfo: UserInfo;
      openingPoint: number;
      point: number;
      score: number;
    }[];
  }[];
}
export interface ZjhHistoryAdapter {
  recordHand(
    table: ZjhTable,
    hand: ZjhHand,
    results: readonly ZjhSettlement[],
    conf: ZjhConfiguration,
  ): void;
  historyPayload(
    table: ZjhTable,
    request: ZjhHistoryRequest | undefined,
    uid: number | undefined,
  ): ZjhHistoryPayload;
  historyDetail(table: ZjhTable, inning: number, uid: number | undefined): ZjhHistoryDetail | null;
}
