import type { RoomConfig } from "../../../../shared/types";
import type { SgayRank, SgayCardInfo } from "./hand";
import type { roomRules } from "./config";
import type { UserInfo, SeatDisplayMember, publicSeat, publicObserver } from "../../core/room/member";
import type { GameContext, TableContext } from "../../core/game-types";
import type { SeatCreationState } from "../../core/room/types";
import type { SgayGame } from "./SgayGame";

export type SgayRules = ReturnType<typeof roomRules>;
export type SgayRoomSeat = Partial<ReturnType<typeof publicSeat>> & { point: number };
export interface SgayRoomInfo {
  roomId: number;
  roomType: number;
  currentInning: number;
  gameTime: number;
  leftTime: number;
  maxPeople: number;
  roomState: number;
  memberList: SgayRoomSeat[];
  OBmemberList: ReturnType<typeof publicObserver>[];
  roomStart: boolean;
  memberNum: number;
}
export type SgayEntryRoomInfo = SgayRoomInfo & ReturnType<SgayGame["extraRoomInfo"]>;
export type SgayStage = "deal" | "bet" | "show";
export interface SgayMember extends SeatDisplayMember {
  uid: number;
  pos: number;
  point: number;
  bot?: boolean;
  pendingDeparture?: boolean;
  standAfterRound?: boolean;
}
export interface SgayPlayer {
  uid: number;
  pos: number;
  name?: unknown;
  icon?: unknown;
  bot?: boolean;
  member: SgayMember;
  openingPoint: number;
  hole: number[];
  result: SgayRank;
  bet: number | null;
  shown: boolean;
  actionAt: number;
  showAt: number;
  manualBet?: boolean;
  aboveMinimumBet?: boolean;
}
export type SgayEvent =
  | {
      uid: number;
      operationType: 1;
      operationData: number;
      bet: number;
      gameState: 4;
      time: number;
    }
  | { uid: number; operationType: 5; gameState: 11; time: number };
export interface SgayHand {
  rules: SgayRules;
  behaviorVersion: number;
  stage: SgayStage;
  stageStartedAt: number;
  deck: number[];
  cutCardIndex?: number;
  pot: number;
  deadline: number;
  players: SgayPlayer[];
  events: SgayEvent[];
  viewers: Set<number>;
  earliest?: number;
  settled?: boolean;
  controlTask?: Promise<void> | null;
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
}
/** Concrete engine state: no index signature or Partial<GameTable> fallback. */
export interface SgayTable {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: number;
  cfg?: RoomConfig;
  members: SgayMember[];
  observers?: { uid: number }[];
  roomRules: SgayRules;
  ante: number;
  currentInning: number;
  phase: string;
  hand?: SgayHand | null;
  closing?: boolean;
  startAt?: number;
  taxCollected?: number;
  history?: SgayHistoryRow[];
}
export type SgayCreatedTable = SgayTable & SeatCreationState;
export interface SgaySession {
  userId?: number;
  ws?: unknown;
  sgayHydrateUntil?: number;
}
export interface SgayIO {
  env?: string;
  wallet?: unknown;
  log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  broadcast(messageId: number, payload?: unknown): void;
  send?(socket: unknown, messageId: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: SgaySession) => void): void;
  sessionFor?(userId: number): { userId?: number; currency?: string; bot?: boolean } | undefined;
}
export interface SgayShowRequest {
  isShow?: unknown;
  card?: unknown;
}
export type SgayGameContext = Omit<GameContext, "table"> & { table: SgayTable };
export type SgayTableContext = Omit<TableContext, "table"> & { table: SgayTable };
export interface SgayHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  inningNum?: unknown;
  excellentGame?: unknown;
}
export interface SgaySettlement {
  uid: number;
  pos: number;
  banker: boolean;
  name: string;
  icon: string;
  xiaZhuData: number;
  cardTypeId: number;
  secondCardTypeId: number;
  cardTypeInfo: SgayCardInfo;
  showCards: number[];
  handPais: number[];
  playerStatus: number;
  insuranceBet: number;
  insuranceProfit: number;
  winInsurance: number;
  raiseMultiple: number;
  multipleAnte: number;
  score: number;
  point: number;
  totalScore: number;
  finallyScore: number;
  isWin: boolean;
  take: number;
  tax: number;
  bonus: number;
}
export interface SgayHistoryPlayer extends SgaySettlement {
  userName: string;
  userIcon: string;
  userInfo: UserInfo;
  openingPoint: number;
  posType: number;
  posName: string;
  cardTypePokers: number[];
  commonPoker: number[];
  totalInsuranceAmount: number;
  winInsuranceScore: number;
  operateList: (
    { operate: 0; gameState: 3; cards: number[]; bet: number } | (SgayEvent & { operate: 1 | 5 })
  )[];
}
export interface SgayHistoryRow {
  inning: number;
  createdAt: number;
  pot: number;
  viewers: number[];
  rules: SgayRules;
  events: SgayEvent[];
  players: SgayHistoryPlayer[];
}
export interface SgayHistoryPayload {
  gameRoomId: number;
  roomTypeName: string;
  blind: string;
  totalNum: number;
  isOfflineData: boolean;
  excellentGame?: boolean;
  beginNum?: number;
  endNum?: number;
  playBackList: {
    gameRoomId: number;
    currentInningNum: number;
    innerEndTime: number;
    currentInningJoin: boolean;
    pot: number;
    insurance: number;
    collect: boolean;
    excellentGame: boolean;
    firstGameList: SgayHistoryPlayer[];
    secondGameList: never[];
    reportMsg: { reportFree: number; bigBlind: number; innerReport: boolean; playerList: never[] };
  }[];
}
export interface SgayHistoryDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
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
export interface SgayHistoryAdapter {
  record(table: SgayTable, hand: SgayHand, results: readonly SgaySettlement[]): void;
  query(
    table: SgayTable,
    body: SgayHistoryRequest | undefined,
    uid: number | undefined,
  ): SgayHistoryPayload;
  historyDetail(
    table: SgayTable,
    inning: number,
    uid: number | undefined,
  ): SgayHistoryDetail | null;
}
