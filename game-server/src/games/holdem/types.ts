import type {
  RoomConfig,
  StoredReplayHand,
  ReplayFormatTable,
  ReplayListRequest,
  ReplayList,
  ReplayDetail,
} from "../../../../shared/types";
import type { SeatDisplayMember } from "../../core/room/member";
import type { RoomStatsTable, SeatCreationState } from "../../core/room/types";
import type { FairIO, FairTable } from "../../core/fair/types";
import type { PokerRank } from "./cards";
import type { GameContext, TableContext } from "../../core/game-types";
import type { SeatRoomInfo } from "../../core/seat/types";
import type { dzpkParams } from "./engine";

export interface HoldemSeat extends SeatDisplayMember {
  name?: unknown;
  icon?: string | number;
  uid: number;
  pos: number;
  point: number;
  bot?: boolean;
  posName?: number;
  streetBet?: number;
  hole?: number[];
  openingPoint?: number;
  allIn?: boolean;
  selectedShowCards?: number[];
  pendingDeparture?: boolean;
  userInfo?: { name?: unknown; icon?: unknown };
}
export interface HoldemObserver extends SeatDisplayMember {
  uid: number;
  bot?: boolean;
  name?: unknown;
  icon?: string | number;
}
/** These fields are initialized on the original seats before the first wager. */
export interface HoldemPlayer extends HoldemSeat {
  streetBet: number;
  totalBet: number;
  hole: number[];
  openingPoint: number;
  lastOperation: number;
  folded: boolean;
  allIn: boolean;
}
export type HoldemStreet = "BET_PERFLOP" | "BET_FLOP" | "BET_TURN" | "BET_RIVER";
export type HoldemReplayAction = {
  replayOrder: number;
  uid: number;
  operate?: number;
  operationType: number;
  isRaise?: boolean;
  bet: number;
  currentBetScore: number;
  totalBetScore: number;
  roundBetScore?: number;
  pot: number;
  gameState: number;
  cards?: number[];
  board?: number[];
};
export interface HoldemHand {
  startTime: number;
  deck: number[];
  cutCardIndex?: number;
  deckPos: number;
  board: number[];
  street: HoldemStreet;
  pot: number;
  currentBet: number;
  minRaise: number;
  actorUid: number;
  lastRaiseUid: number;
  acted: Set<number>;
  deadline: number;
  smallBlindId: number;
  bigBlindId: number;
  bankerId: number;
  underTheGunUid: number;
  replayActions: HoldemReplayAction[];
  replayEvents: HoldemReplayAction[];
  participants?: HoldemPlayer[];
  statsPlayers?: HoldemPlayer[];
  aof?: boolean;
  aofBet?: number;
  aofNextAt?: number;
  critical?: boolean;
  playMode?: number;
  initialBet?: number;
  settled?: boolean;
  botActAt?: number;
  controlTask?: Promise<void> | null;
  /** A synchronous departure closed betting; resume inside the next wallet tick. */
  advanceStreetAfterDeparture?: boolean;
  seatReserveOutcome?: unknown;
  seatRejectedPrepayOutcome?: unknown;
  insurance?: {
    offers: Map<number, { outs: number[]; odds: number; fullPool: number; baoBen: number }>;
    purchases: Map<number, { amount: number; odds: number; hit: boolean; profit: number }>;
    resolved: Set<number>;
    announced: boolean;
  };
}
export interface CriticalTable {
  criticalFlag?: boolean;
  criticalAnte?: number;
  criticalInterval?: string;
  criticalAt?: number;
  createdAt?: number;
  initialBet?: number;
  bigBlind?: number;
}
export interface HoldemTable extends CriticalTable {
  taxCollected?: number;
  gameId: string;
  kind: "normal";
  roomId: number;
  roomType: number;
  cfg: RoomConfig;
  config: { id: string; kind: "normal"; roomTypes: number[]; maxPeople: number; betTime: number };
  currentInning: number;
  roomState: number;
  members: HoldemSeat[];
  observers: HoldemObserver[];
  history?: StoredReplayHand[];
  smallBlind: number;
  bigBlind: number;
  initialBet: number;
  carryMin: number;
  aofBet: number;
  playMode: number;
  roomClassification: number;
  dealerPos: number;
  phase: string;
  startAt: number;
  hand: HoldemHand | null;
  createdAt: number;
  expiresAt: number;
  agentId?: number;
  closing?: boolean;
  retired?: boolean;
  mtt?: unknown;
  straddle?: boolean;
  forceShowCard?: boolean;
  ante?: number;
  botTarget?: number;
  roomFeatures?: RoomStatsTable["roomFeatures"];
  beginSeatFinance?: RoomStatsTable["beginSeatFinance"];
  finishSeatFinance?: RoomStatsTable["finishSeatFinance"];
  recordUserCenter?: RoomStatsTable["recordUserCenter"];
  fairCodes?: FairTable["fairCodes"];
  fairPersistence?: FairTable["fairPersistence"];
}
export type PlayingHoldemTable = Omit<HoldemTable, "hand" | "members"> & {
  hand: HoldemHand;
  members: HoldemPlayer[];
};
export interface HoldemSession {
  userId?: number;
  name?: unknown;
  wallet?: number;
  ws?: unknown;
}
export interface HoldemIO extends FairIO {
  send?(socket: unknown, messageId: number, payload?: unknown): void;
  sendUser?(uid: number, messageId: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: HoldemSession) => void): void;
}
export type HoldemSend = (messageId: number, payload?: unknown) => void;
export interface HoldemActionRequest {
  uid?: unknown;
  operation?: unknown;
  operationData?: unknown;
}
export interface HoldemInsuranceRequest {
  cancel?: unknown;
  amount?: unknown;
  mainPool?: unknown;
  mainIndex?: unknown;
  sidePool?: unknown;
  sideIndex?: unknown;
}
export interface HoldemShowRequest {
  card?: unknown;
  isShow?: unknown;
}
export interface HoldemHistoryAdapter {
  recordHand(table: HoldemTable, hand: HoldemHand, results: readonly HoldemResult[]): void;
  texasHistoryPayload(table: ReplayFormatTable, request?: ReplayListRequest): ReplayList;
  texasHistoryDetail(table: ReplayFormatTable, inning: unknown): ReplayDetail | null;
}
export interface HoldemResult {
  tax?: number;
  xiaZhuData: number;
  cardTypeInfo?: { pokerEnumList: string[]; handCardList: number[]; cardTypeId: number };
  cardTypeId: number;
  insuranceBet: number;
  insuranceProfit: number;
  isWin: boolean;
  uid: number;
  score: number;
  point: number;
  handPais: number[];
  showCards: number[];
  pos: number;
}
export type HoldemRobotSeat = Omit<HoldemSeat, "pos" | "point"> & { pos?: number; point?: number };
export interface HoldemRobotTable {
  members: HoldemRobotSeat[];
  observers?: HoldemObserver[];
  botTarget?: number;
  carryMin?: number;
  bigBlind?: number;
  hand?: {
    board: number[];
    participants?: HoldemRobotSeat[];
    currentBet: number;
    minRaise?: number;
    pot: number;
    street?: HoldemStreet;
    bankerId?: number;
    bigBlindId?: number;
    actorUid?: number;
    acted?: Set<number>;
    deadline: number;
    botActAt?: number;
  } | null;
}
export type HandQuality =
  "air" | "strong" | "trips" | "two-pair" | "overpair" | "top-pair" | "weak-pair" | "board";
export interface HoldemAssessment {
  preflop?: number;
  made?: PokerRank["name"];
  quality?: HandQuality;
  playsBoard?: boolean;
  flushDraw?: boolean;
  straightDraw?: boolean;
  drawOuts?: number;
  wet?: boolean;
  dangerous?: boolean;
}
export interface HoldemEstimate {
  allKnown: boolean;
  knownHumans: boolean;
  exact: boolean;
  share?: number;
  win?: number;
  weakRivals?: boolean;
}

export interface HoldemTournamentClock {
  pauseRequested?: boolean;
  waitingIndex?: number;
  pauseAt?: number;
  delayMs?: number;
  autoPauseIndex?: number;
  restUntil?: number;
}
export interface HoldemTournamentConfig {
  name?: string;
  lateLevel?: number;
  rebuyLimit?: number;
  startedAt?: number;
  levels: {
    min: number;
    max: number;
    bet: number;
    interval: number;
    type?: number;
    level?: number;
  }[];
}
export interface HoldemTournamentView {
  id: number;
  config: HoldemTournamentConfig;
  clock?: HoldemTournamentClock;
  level?: number;
  reentries?: Map<number, number>;
  finalResults?: Map<number, unknown>;
}
export interface HoldemEntryTable extends HoldemTable, Omit<SeatCreationState, keyof HoldemTable> {
  mtt?: HoldemTournamentView;
}
export interface HoldemRoomInfo extends SeatRoomInfo {
  playMode: number;
  dzpk: ReturnType<typeof dzpkParams>;
}
export type HoldemGameContext = Omit<GameContext, "table"> & { table: HoldemEntryTable };
export type HoldemTableContext = Omit<TableContext, "table"> & { table: HoldemEntryTable };
export interface HoldemMessage {
  uid?: unknown;
  operation?: unknown;
  operationData?: unknown;
  card?: unknown;
  isShow?: unknown;
  tipsListStr?: unknown;
  beginNum?: unknown;
  endNum?: unknown;
  [field: string]: unknown;
}
/** Only the existing blind display/clock facade is used here. Its internal
 * match orchestration is a separate migration boundary. */
export interface HoldemBlindExports {
  blindAt(
    config: HoldemTournamentConfig,
    at: number,
    clock?: HoldemTournamentClock,
  ): {
    index: number;
    smallBlind: number;
    bigBlind: number;
    ante: number;
    nextSmallBlind: number;
    nextBigBlind: number;
    nextAnte: number;
    currentBlindLv: number;
    nextUpBlindTime: number;
    nextBlindAt: number;
    isStopIncrBlind: boolean;
    resting: boolean;
    automaticPause: boolean;
  };
  tournamentRestSeconds(clock: HoldemTournamentClock, at?: number): number;
}
