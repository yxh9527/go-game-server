export interface PanelProfile {
  uid?: number;
  name?: unknown;
  icon?: unknown;
}
export interface PanelEnd {
  winUid?: unknown;
  last5Cards?: unknown;
  fanjiangCards?: unknown;
  addFanCard?: unknown;
  winHuTypes?: unknown;
  drawCardUid?: unknown;
  drawCard?: unknown;
  finalHuBranchMap?: unknown;
}
export interface PanelAction {
  uid?: number;
  operate?: number;
  operationType?: number;
  gameState?: number;
  bet?: number;
  currentBetScore?: number;
  isRaise?: boolean;
  replayOrder?: number;
}
export interface PanelStatisticsPlayer extends PanelResult {
  operateList?: PanelAction[];
}
export interface PanelStatisticsRecord {
  id?: unknown;
  agentId?: unknown;
  userId?: unknown;
  currency?: unknown;
  roomType?: unknown;
  roomId?: unknown;
  inning?: unknown;
  endedAt?: number;
  net: number;
  effectiveBet?: number;
  playMode?: number;
  replayOnly?: boolean;
  players?: unknown;
  events?: PanelAction[];
  commonCards?: unknown;
  detail?: {
    firstGameList?: unknown;
    commonCards?: unknown;
    nativeHistory?: NativeHistoryEvidence;
  };
}
export interface NativeFactEvidence {
  version?: unknown;
  playerId?: unknown;
  known?: unknown;
  manualBet?: unknown;
  doubled?: unknown;
  split?: unknown;
  insuranceBuy?: unknown;
  betOpportunity?: unknown;
  aboveMinimumBet?: unknown;
  manualGrab?: unknown;
  positiveGrab?: unknown;
  clientSubmitted?: unknown;
  extended?: unknown;
  clientDiscard?: unknown;
  serverDiscard?: unknown;
}
export interface NativeHistoryEvidence {
  row?: { currentInningNum?: unknown; gameRoomId?: unknown };
  events?: unknown;
  blackjackBehavior?: NativeFactEvidence;
  seatChoiceBehavior?: NativeFactEvidence;
  arrangementBehavior?: NativeFactEvidence;
  mahjongBehavior?: NativeFactEvidence;
}
export interface NativeRecordEvidence {
  roomType?: unknown;
  inning?: unknown;
  roomId?: unknown;
  detail?: { nativeHistory?: NativeHistoryEvidence };
}
export interface NativeActionEvidence {
  uid?: unknown;
  operationType?: unknown;
  operation?: unknown;
  gameState?: unknown;
  bet?: unknown;
  currentBetScore?: unknown;
  round?: unknown;
  banker?: unknown;
  actionType?: unknown;
  amount?: unknown;
}
export interface BehaviorPlayerEvidence {
  uid?: number;
  grab?: unknown;
  manualGrab?: unknown;
  bet?: unknown;
  manualBet?: unknown;
  aboveMinimumBet?: unknown;
  result?: unknown;
  clientSubmittedArrangement?: unknown;
  arrangementExtensions?: unknown;
  clientDiscard?: unknown;
  serverDiscard?: unknown;
  discardCount?: unknown;
}
export interface BehaviorHandEvidence {
  behaviorVersion?: unknown;
  settled?: unknown;
  bankerUid?: unknown;
  players?: BehaviorPlayerEvidence[];
}
export interface ZjhBehavior {
  known: boolean;
  voluntary: boolean;
  raised: boolean;
}
export interface BlackjackBehavior {
  known: boolean;
  manualBet: boolean;
  doubled: boolean;
  split: boolean;
  insuranceBuy: boolean;
}
export interface SeatBehavior {
  known: boolean;
  betOpportunity: boolean;
  manualBet: boolean;
  aboveMinimumBet: boolean;
  manualGrab: boolean;
  positiveGrab: boolean;
}
export interface ArrangementBehavior {
  known: boolean;
  clientSubmitted: boolean;
  extended: boolean;
}
export interface DiscardBehavior {
  known: boolean;
  clientDiscard: boolean;
  serverDiscard: boolean;
}
export type PanelMetric = number | "--";
export interface PanelBetRates {
  flip3BetRate: PanelMetric;
  flip3BetNum: PanelMetric;
  flip4BetRate: PanelMetric;
  flip4BetNum: PanelMetric;
  postFlop3BetRate?: PanelMetric;
  postFlop3BetNum?: PanelMetric;
}
export interface PanelBehaviorTotals {
  manualBetHands?: number;
  manualBetPercent?: number;
  doubleHands?: number;
  doublePercent?: number;
  splitHands?: number;
  splitPercent?: number;
  insuranceBuyHands?: number;
  insuranceBuyPercent?: number;
  betOpportunityHands?: number;
  aboveMinimumBetHands?: number;
  aboveMinimumBetPercent?: number;
  manualGrabHands?: number;
  manualGrabPercent?: number;
  positiveGrabHands?: number;
  positiveGrabPercent?: number;
  clientArrangementHands?: number;
  clientArrangementPercent?: number;
  serverArrangementHands?: number;
  serverArrangementPercent?: number;
  extendedArrangementHands?: number;
  extendedArrangementPercent?: number;
  clientDiscardHands?: number;
  clientDiscardPercent?: number;
  serverDiscardHands?: number;
  serverDiscardPercent?: number;
}
export interface PanelStatistics extends PanelBehaviorTotals {
  totalHands: PanelMetric;
  flipManualBetPercent: PanelMetric;
  joinPercent: PanelMetric;
  tableJoinPercent: PanelMetric;
  todayScore: number;
  oneWeekScore: number;
  oneWeekHands: number;
  netWinHands?: number;
  winPercent?: number;
  tableMateRateList: (PanelBetRates & { uid: number; nickName: unknown; rate: number })[];
  userFillingRate: PanelBetRates;
}
export interface PanelStatisticsOptions {
  targetId?: unknown;
  roomId?: unknown;
  roomType?: unknown;
  now?: number;
  complete?: boolean;
}
export interface PersistedPanelPlayer {
  uid: number;
  userName: unknown;
  userIcon: unknown;
  score: number;
  isWin: boolean;
  handPais: unknown[];
  showCards: unknown[];
  operateList?: PanelAction[];
}
export interface PersistedPanelRecord {
  id?: unknown;
  agentId?: unknown;
  userId?: unknown;
  currency?: unknown;
  roomType: number;
  roomId?: unknown;
  inning?: unknown;
  endedAt?: number;
  net: number;
  effectiveBet: number;
  playMode: number;
  players: PersistedPanelPlayer[];
  raised: boolean;
  voluntary: boolean;
  countersKnown: boolean;
  behaviorVersion?: 1 | 2 | 3 | 4 | 5;
  blackjackActions?: Omit<BlackjackBehavior, "known">;
  seatChoices?: Omit<SeatBehavior, "known">;
  arrangementChoices?: Omit<ArrangementBehavior, "known">;
  mahjongDiscards?: Omit<DiscardBehavior, "known">;
  commonCards?: unknown[];
  events?: PanelAction[];
}
export interface PlayerNote {
  remarkName?: string;
  remarkMessage?: string;
  mark?: number;
}
type NoteField<K, T> = K extends "remarkName" | "remarkMessage"
  ? string | undefined
  : K extends "mark"
    ? number | undefined
    : T;
type NoteInfo<T> = T extends object ? { [K in keyof T]: NoteField<K, T[K]> } & PlayerNote : T;
/** Preserve unrelated protocol fields, but widen names/notes which the
 * viewer's projection can replace. Recurse only through supported lists. */
export type NoteProjection<T> = T extends readonly unknown[]
  ? { [K in keyof T]: NoteProjection<T[K]> }
  : T extends object
    ? {
        [K in keyof T]: K extends "memberList" | "OBmemberList" | "obMemberList" | "userList"
          ? NoteProjection<T[K]>
          : K extends "userInfo"
            ? NoteInfo<T[K]>
            : K extends "userName"
              ? T[K] | string
              : NoteField<K, T[K]>;
      } & PlayerNote
    : T;
/** Protocol objects are traversed only at the existing public list fields. */
export interface NotePayload {
  uid?: unknown;
  userInfo?: { uid?: unknown; [key: string]: unknown };
  userName?: unknown;
  remarkName?: string;
  remarkMessage?: string;
  mark?: number;
  memberList?: unknown[];
  OBmemberList?: unknown[];
  obMemberList?: unknown[];
  userList?: unknown[];
  [key: string]: unknown;
}
export interface PanelResult {
  uid?: number;
  score?: number;
  isWin?: boolean;
  pos?: number;
  banker?: boolean;
  point?: number;
  xiaZhuData?: number;
  grabBankerPoint?: number;
  raiseMultiple?: number;
  multipleAnte?: number;
  cardTypeId?: number;
  niuType?: number;
  handCardListWithLaiZi?: unknown;
  evalResult?: unknown;
  handResults?: unknown;
  insuranceBet?: number;
  insuranceAmount?: number;
  insuranceProfit?: number;
  handCards?: unknown;
  groupCards?: unknown;
  huCard?: unknown;
  queType?: unknown;
  winLoseStatus?: unknown;
  finalHuInfo?: { huOperateCode?: number; huTypeList?: readonly unknown[] };
  userInfo?: PanelProfile;
  userName?: unknown;
  userIcon?: unknown;
  name?: unknown;
  icon?: unknown;
  showCards?: unknown;
  cards?: unknown;
  ownCards?: unknown;
  handPais?: unknown;
  cardList?: unknown;
  commonPoker?: unknown;
}
export interface PanelHandRecord {
  roomId?: number;
  roomType?: number;
  playMode?: number;
  inning?: number;
  endedAt?: number;
  players?: readonly PanelResult[];
  commonCards?: readonly unknown[];
  end?: PanelEnd;
  dealerResults?: readonly unknown[];
  detail?: { gameEndData?: unknown };
  userId?: number;
  net?: number;
  effectiveBet?: number;
}
export interface PokerPanelRow {
  gameRoomId?: number;
  currInning?: number;
  currentInningNum?: number;
  endTime?: number;
  innerEndTime?: number;
  roomType: number;
  playMode: number;
  ownScore?: number;
  ownCards: unknown[];
  winCards: unknown[];
  winScore: number;
  commonCards: unknown[];
  winName: unknown;
  firstGameList: {
    uid: number;
    userName: unknown;
    userIcon: unknown;
    score?: number;
    isWin: boolean;
    handPais: unknown[];
    showCards: unknown[];
  }[];
  effectiveBet: number;
}
