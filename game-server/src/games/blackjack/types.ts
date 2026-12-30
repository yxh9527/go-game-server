import type { RoomConfig } from "../../../../shared/types";
import type { GameContext, TableContext } from "../../core/game-types";
import type { SeatDisplayMember, publicSeat, publicObserver } from "../../core/room/member";
import type { BlackjackRank } from "./hand";
import type { roomRules } from "./config";
import type { SeatCreationState } from "../../core/room/types";
import type { BlackjackGame } from "./BlackjackGame";
import type { FairTable } from "../../core/fair/types";

export type BlackjackRules = ReturnType<typeof roomRules>;
export type BlackjackState = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export type PlayerAction = "HIT" | "STAND" | "DOUBLE" | "SPLIT";
export type AvailableAction = PlayerAction | "INSURANCE_BUY" | "INSURANCE_SKIP";
export interface BlackjackSession {
  userId?: number;
  ws?: unknown;
  wallet?: number;
  availableBalance?: number;
  bot?: boolean;
  name?: unknown;
  icon?: unknown;
}
export interface BlackjackMember extends SeatDisplayMember {
  uid: number;
  pos: number;
  point: number;
  totalBet?: number;
  bot?: boolean;
  pendingDeparture?: boolean;
  standAfterRound?: boolean;
  winStreak?: number;
  displaySeat?: number;
  casinoWalletSession?: BlackjackSession;
}
export interface BlackjackBetHand {
  handIndex: number;
  cards: number[];
  betAmount: number;
  splitHand: boolean;
  doubled: boolean;
  stood: boolean;
  score: number;
}
export interface BlackjackPlayer {
  uid: number;
  pos: number;
  bot?: boolean;
  member: BlackjackMember;
  name?: unknown;
  icon?: unknown;
  actionOrder: number;
  openingPoint: number;
  hole: number[];
  hands: BlackjackBetHand[];
  currentHandIndex: number;
  mainBet: number;
  insuranceOperated: boolean;
  insuranceAmount: number;
  insuranceProfit: number;
  actAt: number;
}
export type BlackjackHandRow = BlackjackBetHand & BlackjackRank & { cardCount: number };
export type BlackjackHandResult = BlackjackRank & {
  handIndex: number;
  handCards: number[];
  xiaZhuData: number;
  doubled: boolean;
  stood: boolean;
  splitHand: boolean;
  score: number;
};
export interface BlackjackPlayerRow {
  uid: number;
  pos: number;
  point: number;
  betAmount: number;
  mainBet: number;
  pairBet: number;
  notPairBet: number;
  insuranceOperated: boolean;
  insuranceAmount: number;
  insuranceProfit: number;
  stood: boolean;
  actionOrder: number;
  currentHandIndex: number;
  availableActions: AvailableAction[];
  hands: BlackjackHandRow[];
}
export interface BlackjackActionRow {
  cutCardIndex?: number;
  round: number;
  gameState: BlackjackState;
  uid: number;
  banker: boolean;
  pos: number;
  displaySeat: number;
  actionOrder: number;
  handIndex: number;
  actionType: number;
  amount: number;
  insuranceAmount: number;
  insuranceProfit: number;
  point: number;
  handEndType: number;
  hands: BlackjackHandRow[];
  handResults: BlackjackHandResult[];
}
export interface BlackjackBankerSnapshot {
  uid: number;
  bankerType: number;
  cap: number;
  proportion: number;
  score: number;
  denominator?: number;
  entry: CasinoBankerEntry;
}
export interface BlackjackBankerResult {
  uid: number;
  name: string;
  icon: string;
  score: number;
  take: number;
  xiaZhuData: number;
  areas: { bankerType: number; score: number; proportion: number; take: number }[];
}
export interface BlackjackRound {
  rules: BlackjackRules;
  state: BlackjackState;
  deadline: number;
  stateStart: number;
  newShoe: boolean;
  deck: number[];
  cutCardIndex?: number;
  cursor: number;
  dealtIndices: number[];
  /** Casino fair ownership cached before deferred beginFairHand commit. */
  pendingDealtCards?: Record<number, { playerId: number; seatPos: number }>;
  dealer: number[];
  players: BlackjackPlayer[];
  turn: number;
  settled: boolean;
  actionList: BlackjackActionRow[];
  viewers: Set<number>;
  sideWagers?: Map<number, CasinoSideAccount>;
  results?: BlackjackSettlement[];
  pot?: number;
  bankers?: BlackjackBankerSnapshot[];
  bankerTotals?: number[];
  statsPlayers?: (
    | BlackjackPlayer
    | BlackjackBankerResult
    | (CasinoSideResult & {
        departureSession: BlackjackSession;
      })
  )[];
  bankerExposure?: number[];
  bankerSettled?: boolean;
  controlTask?: Promise<void> | null;
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
}
export interface BlackjackTable {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: number;
  cfg?: RoomConfig;
  members: BlackjackMember[];
  observers?: { uid: number; bot?: boolean; name?: unknown; icon?: unknown; point?: number }[];
  roomRules: BlackjackRules;
  ante: number;
  carryMin: number;
  playMode: number;
  currentInning: number;
  phase: string;
  hand?: BlackjackRound | null;
  closing?: boolean;
  startAt?: number;
  houseNetScore?: number;
  shoe?: { cards: number[]; cursor: number; cutIndex: number; cutCardIndex?: number; color: number };
  history?: BlackjackHistoryRow[];
  casinoWalletDirty?: Map<number, { session: BlackjackSession; revision: number }>;
  casinoWalletTask?: Promise<void>;
  casinoBankers?: CasinoBankerState;
  fairCodes?: FairTable["fairCodes"];
}
export type BlackjackCreatedTable = BlackjackTable & SeatCreationState;
export interface BlackjackIO {
  env?: string;
  wallet?: unknown;
  log?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void };
  broadcast(messageId: number, payload?: unknown): void;
  send?(socket: unknown, messageId: number, payload?: unknown): void;
  sendUser?(userId: number, messageId: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: BlackjackSession) => void): void;
  sessionFor?(userId: number): BlackjackSession | undefined;
}
export type BlackjackGameContext = Omit<GameContext, "table"> & { table: BlackjackTable };
export type BlackjackTableContext = Omit<TableContext, "table"> & { table: BlackjackTable };
export type BlackjackSeatView = Partial<ReturnType<typeof publicSeat>> & {
  point: number;
  displaySeat?: number;
};
export type BlackjackPublicSeat = ReturnType<typeof publicSeat> & { displaySeat?: number };
export interface BlackjackRoomInfo {
  roomId: number;
  roomType: number;
  currentInning: number;
  gameTime: number;
  leftTime: number;
  maxPeople: number;
  roomState: number;
  memberList: BlackjackSeatView[];
  OBmemberList: ReturnType<typeof publicObserver>[];
  roomStart: boolean;
  memberNum: number;
}
export type BlackjackEntryRoomInfo = BlackjackRoomInfo & ReturnType<BlackjackGame["extraRoomInfo"]>;
export interface BlackjackCarryPanel {
  reason: number;
  carryMin: number;
  carryDefault: number;
  carryMax: number;
  configCarryMax: number;
  carryBalance: number;
  accountBalance: number;
  leftTime: number;
  freezePoint: number;
  carryInMultiple: number;
  carryType: number;
  carryCustom: number;
  isByServerSettle: boolean;
}
export interface BlackjackRequest {
  betAmount?: unknown;
  betArea?: unknown;
  targetPos?: unknown;
  pairAmount?: unknown;
  notPairAmount?: unknown;
  buyInsurance?: unknown;
}
export type BlackjackBetError =
  "ILLEGAL_OPERATION" | "BET_FAILED" | "BET_OVER_MAX_LIMIT" | "CLUB_USER_POINT_NOT_ENOUGH";
export type BlackjackSettlement = BlackjackPlayerRow &
  BlackjackRank & {
    tax?: number;
    score: number;
    gameScore: number;
    xiaZhuData: number;
    handResults: BlackjackHandResult[];
    cards: number[];
    winStreak: number;
    publicDeckIndices: number[];
  };
export interface BlackjackSnapshot {
  currentInning: number;
  gameState: BlackjackState;
  serverNow: number;
  stateDeadline: number;
  currentActionPlayerId: number;
  currentActionHandIndex: number;
  currentActionAvailableActions: AvailableAction[];
  selfAvailableActions: AvailableAction[];
  players: BlackjackPlayerRow[];
  actionList: BlackjackActionRow[];
  dealerCards: number[];
  dealerPointValue: number;
  dealerPointValues: number[];
  insuranceCollect: boolean;
  cutDeck: boolean;
  cutCardIndex?: number;
  cutCardReached: boolean;
  shoeDeckColor: number;
  shoeDealCount: number;
  settleList?: (BlackjackSettlement | CasinoObserverSettlement)[];
}
export interface BlackjackHistoryPlayer {
  tax?: number;
  observerSideBet?: boolean;
  uid: number;
  name: string;
  icon: string;
  banker: boolean;
  score: number;
  insuranceBet: number;
  insuranceProfit: number;
  handResults: BlackjackHandResult[];
  pos?: number;
  displaySeat?: number | string;
  seatUnavailable?: boolean;
  pairBet?: number;
  pairProfit?: number;
  notPairBet?: number;
  notPairProfit?: number;
  sideAnteBetTotal?: number;
  sideAnteProfitTotal?: number;
}
export type BlackjackBankerHistory = Record<
  string,
  { bankers: { uid: number; name: string; icon: string; proportion: number; score: number }[] }
>;
export interface BlackjackHistoryRow {
  inning: number;
  createdAt: number;
  viewers: number[];
  players: BlackjackHistoryPlayer[];
  bankerSettles?: BlackjackBankerHistory;
  sideBetReviews?: Record<number, import("./casino").SideReview>;
}
export interface BlackjackHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  beginNum?: unknown;
  inningNum?: unknown;
}
export interface BlackjackHistoryPayload {
  innerEndTime?: number;
  currentInning: number;
  total: number;
  sideBetReviews?: (import("./casino").SideReview | null)[];
  gameBackInfo: {
    gameRoomId: number;
    gameId: number;
    roomTypeName: string;
    ante: number;
    playMode: number;
    inningInfo: BlackjackHistoryPlayer[][];
    bankerSettles?: BlackjackBankerHistory[];
  };
}
export interface BlackjackHistoryAdapter {
  record(
    table: BlackjackTable,
    hand: BlackjackRound,
    results: readonly BlackjackSettlement[],
  ): void;
  query(
    table: BlackjackTable,
    body: BlackjackHistoryRequest,
    uid: number | undefined,
  ): BlackjackHistoryPayload;
}
/** Reviewed display boundary; casino wallet implementation is migrated separately. */
export interface BlackjackCasinoDisplay {
  displaySeat(position: number): number;
  isCasino(table: { playMode: number }): boolean;
}
export type CasinoBankerType = 1 | 2;
export interface CasinoCollateral {
  uid: number;
  point: number;
  bot?: boolean;
}
export interface CasinoBankerEntry {
  uid: number;
  name: string;
  icon: string;
  session: BlackjackSession;
  bankerType: CasinoBankerType;
  amount: number;
  maxWinLoseAmount: number;
  bankerCount: number;
  totalBankerCount: number;
  totalWinLoseAmount: number;
  onBanker: boolean;
  proportion: number;
  order: number;
  pendingCancel?: boolean;
  disconnected?: boolean;
  disconnectCancel?: boolean;
  removed?: boolean;
  dirty?: boolean;
  carryIn?: number;
  collateralMember?: CasinoCollateral;
  pendingChange?: { amount?: number; maxWinLoseAmount?: number; bankerCount?: number };
}
export interface CasinoRefund {
  entry: CasinoBankerEntry;
  session: BlackjackSession;
  amount: number;
  purpose: "down" | "reduce" | "seat";
  member: BlackjackMember | null;
  credited: boolean;
  failureNotified?: boolean;
}
export interface CasinoBankerState {
  entries: CasinoBankerEntry[];
  history: [number[], number[]];
  sequence: number;
  preparedInning: number;
  refunds?: CasinoRefund[];
  task?: Promise<void>;
  collaterals?: Map<number, CasinoCollateral>;
}
export interface CasinoContext {
  table: BlackjackTable;
  io: BlackjackIO;
  session?: BlackjackSession;
  send?: (id: number, payload?: unknown) => void;
  runtime?: { log?: { error(...args: unknown[]): void } };
}
export interface CasinoPlayerContext extends CasinoContext {
  session: BlackjackSession;
  send(id: number, payload?: unknown): void;
}
export interface CasinoBankerRequest {
  bankerType?: unknown;
  amount?: unknown;
  maxWinLoseAmount?: unknown;
  bankerCount?: unknown;
}
export interface CasinoBankerRow {
  uid: number;
  name: string;
  icon: string;
  amount: number;
  maxWinLoseAmount: number;
  bankerCount: number;
  totalBankerCount: number;
  totalWinLoseAmount: number;
  onBanker: boolean;
  proportion: number;
}
export interface CasinoBankerList {
  normalBankerDataList: CasinoBankerRow[];
  specialBankerDataList: CasinoBankerRow[];
  normalMaxWinLoseAvg: number;
  specialMaxWinLoseAvg: number;
  normalTotalBet: number;
  specialTotalBet: number;
}
export interface CasinoSeatInput {
  tax?: number;
  uid: number;
  pos?: number;
  betAmount?: number;
  score?: number;
  availableActions?: readonly string[];
}
export interface CasinoStateInput {
  gameState?: number;
  players?: CasinoSeatInput[];
  actionList?: { pos: number }[];
  settleList?: CasinoSeatInput[];
  currentActionPlayerId?: number;
}
export interface CasinoStateExtension {
  stateStart: number;
  sideBets: Record<number, Record<number, CasinoSideStake>>;
  sideBetLimit: Pick<
    BlackjackRules,
    "pairMinBet" | "pairMaxBet" | "notPairMinBet" | "notPairMaxBet"
  >;
  selfAvailableActions: readonly string[];
  currentActionDisplaySeat: number;
}
export interface CasinoSideStake {
  ante: number;
  pair: number;
  notPair: number;
  anteProfit?: number;
  pairProfit?: number;
  notPairProfit?: number;
}
export interface CasinoSideAccount {
  session: BlackjackSession;
  seats: Map<BlackjackPlayer, CasinoSideStake>;
}
export interface CasinoSideResult {
  tax?: number;
  uid: number;
  name: string;
  icon: string;
  score: number;
  xiaZhuData: number;
  observerSideBet: true;
  pairBet?: number;
  pairProfit?: number;
  notPairBet?: number;
  notPairProfit?: number;
  sideAnteBetTotal?: number;
  sideAnteProfitTotal?: number;
}
export interface CasinoObserverSettlement extends CasinoSideResult {
  point: number;
  pos: -1;
}

/** The reviewed interface used by casino callers. The shared wallet
 * implementation remains a separate, progressively typed migration boundary. */
export interface CasinoFinanceResult {
  pump?: number;
  session: BlackjackSession;
  payout: number;
  record: unknown;
  netScore?: number;
  carry?: { token: string; tableKey: string; revision: number };
}
export interface CasinoBankerAccount {
  session: BlackjackSession;
  member?: CasinoCollateral;
  cap: number;
  score: number;
}
/** Use the checked implementation exports, including asynchronous outcomes. */
export type CasinoWalletFacade = Pick<
  typeof import("../../wallet/index"),
  "walletOf" | "debit" | "credit" | "walletSucceeded" | "walletBalance"
>;
