import type { PlayerSession, RoomState, GameDefinition } from "../../../../../shared/types";
import type { GameContext, TableContext, TableIO, GameSend } from "../../game-types";
import type {
  HundredSettings,
  HundredTable,
  HundredCreatedTable,
  HundredBet,
  HundredPhase,
  HundredRequest,
} from "../types";
import type { WalletSession, CarryMember, AuthorityTable } from "../../../wallet/types";

export interface CardShoeMode {
  name: string;
  openingDeal?: HundredPhase;
  betSeconds: number;
  tableOwner: boolean;
  playerBanker: boolean;
  robots: boolean;
}
export interface CardShoeSettings extends HundredSettings, TableOwnerConfig {
  modes: Readonly<Record<number, CardShoeMode>>;
  decks: number;
  cutIndex: number;
  odds: Readonly<Record<number, number>>;
  bankerAreas: number[][];
}
export interface CardShoeArea extends HundredBet {
  oddsList: number[];
}
export interface CardShoePrice {
  oddsList: number[];
  odds?: number;
}
export type CardShoePrices = Record<number, CardShoePrice>;
/** Fields used by this shared entry, without claiming the engine's hand state
 * has already been migrated. These views keep the original resident objects. */
export interface CardShoeTable extends HundredTable, TableOwnerState {
  fairCodes?: import("../../fair/types").FairTable["fairCodes"];
  fairPersistence?: import("../../fair/types").FairPersistence;
  fairStateInning?: number;
  kind: "hundred";
  config: CardShoeSettings;
  cfg: HundredTable["cfg"] & TableOwnerTable["cfg"];
  state: number;
  playMode: number;
  preparedHand?: object | null;
  lastResult?: object | null;
  hundredBankers?: HundredBankerState;
  shuffleRequested?: boolean;
  totalBetsByArea: CardShoeArea[];
}
export interface CardShoeFields {
  cutCardIndex?: number;
  totalCardsNum: number;
  remainCardsNum: number;
  cutIndex: number;
  collectCardCount: number;
  dealCardCount: number;
  dealRealCount: number;
  supplyState: number;
  ways: { 1: unknown[]; 9: unknown[] };
  deck: number[];
  deckPos: number;
  lastResult: null;
  playMode: number;
  state: number;
  cardColor: number;
  roomIndex: number;
}
export type CardShoeCreatedTable = Omit<
  HundredCreatedTable,
  "config" | "state" | "totalBetsByArea"
> &
  Omit<CardShoeFields, "lastResult"> &
  CardShoeTable;
export type CardShoeContext<TTable extends CardShoeTable = CardShoeTable> = Omit<
  GameContext,
  "table"
> & { table: TTable };
export type CardShoeClockContext<TTable extends CardShoeTable = CardShoeTable> = Omit<
  TableContext,
  "table"
> & { table: TTable };
export interface CardShoeRequest extends HundredRequest {
  currInning?: unknown;
}
export interface CardShoeBetInput {
  areaId?: unknown;
  total?: unknown;
}
export interface CardShoeSnapshot extends Record<string, unknown> {
  roomType: number;
  roomId: number;
  inning: number;
  state: number;
  points: number | undefined;
  myBets: HundredBet[];
  totalBetsByArea: Record<number, number>;
}
/** Each reviewed game supplies the engine for its own resident table. Public
 * legacy entry points interpret RoomState separately; this is not validation. */
export interface CardShoeEngine<
  TTable extends CardShoeTable = CardShoeTable,
> {
  makeShoe(decks: number): number[];
  emptyAreas(odds: CardShoeSettings["odds"]): CardShoeArea[];
  currentOdds(table: TTable): CardShoePrices;
  roomConf(
    table: TTable,
  ): { roomType: string | number | undefined; playMode: number } & Record<string, unknown>;
  enterSnapshot(table: TTable, session: PlayerSession): CardShoeSnapshot;
  multiRoomSnapshot?(table: TTable, session: PlayerSession): CardShoeSnapshot;
  prepareHand(io: TableIO, table: TTable): unknown;
  applyCycle(io: TableIO, table: TTable, cycle: number): void | Promise<unknown>;
  phasesFor(table: TTable): HundredPhase[];
  roadSnapshot(table: TTable): Record<number, unknown>;
  publicState(table: TTable): Record<string, unknown>;
}
export interface CardShoeHistoryDetail extends Record<string, unknown> {
  gameRoomId: number;
  currInning: number;
  betDetailTableMap: Record<
    number,
    {
      areaId: number;
      betScore: number;
      realScore: number;
      score: number;
      tax: number;
      odds?: number;
    }
  >;
  bankerInningData?: {
    bankerInningInfoMap: Record<
      number,
      { dataMap: Record<number, { score: number; proportion: number }> }
    >;
    bankerAreaTotalBet: Record<number, number>;
    bankerTotalWinLoseMap: Record<number, number>;
  };
}
export interface CardShoeHistory {
  list(ctx: GameContext): Promise<{ gameRoomId: number; list: number[] }>;
  detail(ctx: GameContext, inning: number): Promise<CardShoeHistoryDetail | null>;
}

export type HundredBankerType = 1 | 2;
export interface HundredBankerChange {
  amount?: number;
  maxWinLoseAmount?: number;
  bankerCount?: number;
}
export interface HundredBankerEntry extends HundredBankerChange {
  uid: number;
  name: string;
  icon: string;
  session: WalletSession;
  bankerType: HundredBankerType;
  amount: number;
  maxWinLoseAmount: number;
  bankerCount: number;
  totalBankerCount: number;
  totalWinLoseAmount: number;
  onBanker: boolean;
  order: number;
  proportion?: number;
  pendingChange?: HundredBankerChange;
  pendingCancel?: boolean;
  disconnectCancel?: boolean;
  removed?: boolean;
  dirty?: boolean;
  collateralMember?: CarryMember;
}
export interface HundredBankerRefund {
  e: HundredBankerEntry;
  amount: number;
  remove: boolean;
  credited: boolean;
}
export interface HundredBankerState {
  entries: HundredBankerEntry[];
  refunds: HundredBankerRefund[];
  history: number[][];
  order: number;
  preparedInning?: number;
  task?: Promise<void> | null;
  collaterals?: Map<number, CarryMember>;
}
export interface HundredBankerAllocation {
  entry: HundredBankerEntry;
  cap: number;
  denominator: number;
  bankerType: number;
}
export interface HundredBankerHand {
  bankers?: HundredBankerAllocation[];
  bankerExposure?: number[];
}
export interface HundredBankerTable extends Pick<
  AuthorityTable,
  "inning" | "roomId" | "roomType" | "agentId"
> {
  hundredBankers?: HundredBankerState;
  preparedHand?: HundredBankerHand | null;
  totalBetsByArea?: HundredBet[];
}
export interface HundredBankerIO {
  wallet?: unknown;
  broadcast?: GameSend;
  sendUser?(uid: number, id: number, payload?: unknown): void;
}
/** Public hooks still enter through the original registry/context boundary. */
export interface HundredBankerHost {
  table: RoomState;
  io: HundredBankerIO;
  wallet?: unknown;
  runtime?: unknown;
  session?: WalletSession;
}
export interface HundredBankerPlayerHost extends HundredBankerHost {
  session: WalletSession;
  send: GameSend;
}
export type HundredBankerContext = Omit<HundredBankerHost, "table"> & { table: HundredBankerTable };
export type HundredBankerPlayerContext = Omit<HundredBankerPlayerHost, "table"> & {
  table: HundredBankerTable;
};
export interface HundredBankerRequest {
  roomId?: unknown;
  bankerType?: unknown;
  amount?: unknown;
  maxWinLoseAmount?: unknown;
  bankerCount?: unknown;
}
export type HundredBankerListEntry = Pick<
  HundredBankerEntry,
  | "uid"
  | "name"
  | "icon"
  | "amount"
  | "maxWinLoseAmount"
  | "bankerCount"
  | "totalBankerCount"
  | "totalWinLoseAmount"
  | "onBanker"
> & { proportion: number };
type Prefix = "normal" | "special";
export type HundredBankerList = Record<`${Prefix}MaxWinLoseAvg` | `${Prefix}TotalBet`, number> &
  Record<`${Prefix}BankerDataList`, HundredBankerListEntry[]>;
export interface HundredBankerSettlement extends CardBankerSettlement {
  normalProportion: number;
  specialProportion: number;
}
export interface HundredBankerResult {
  settlements?: ReadonlyMap<number, { areaWinningScores: Readonly<Record<number, number>> }>;
  bankersSettled?: boolean;
  bankerSettlements?: Map<number, CardBankerSettlement>;
  bankerTotalWinLoseMap?: Record<number, number>;
}

export interface TableOwnerSettings {
  betTime: number;
  peekTime: number;
  dealer: number;
  bg: number;
}
export interface TableOwnerConfig extends Record<string, unknown> {
  ownerDefaults: Readonly<TableOwnerSettings>;
  ownerMinBalance: number;
  ownerOnlyBet: boolean;
  ownerCanFlyWithBets: boolean;
  ownerActiveBetAreas: readonly number[];
  ownerBetTimes: readonly number[];
  ownerPeekTimes: readonly number[];
  ownerPeekFinishMs: number;
  ownerShuffleAfterHands: number;
  ownerAppearanceCooldownSeconds: number;
  ownerAppearance: {
    dealerRanges: readonly (readonly [number, number])[];
    bgRange: readonly [number, number];
  };
}
export interface TableOwner {
  uid: number;
  name: unknown;
  appearanceAt: number;
  claimedAt: number;
  releasePending: boolean;
}
export interface TableOwnerState {
  baccaratOwner?: TableOwner | null;
  baccaratOwnerSettings?: TableOwnerSettings;
  baccaratOwnerPending?: Partial<TableOwnerSettings>;
  baccaratOwnerPeekFinished?: string;
}
export interface TableOwnerTable extends TableOwnerState {
  roomId: number;
  state: number;
  inning: number;
  playMode: number;
  phaseEndsAt?: number;
  hundredPhaseIndex?: number;
  cfg: { vip_min_balance?: unknown };
  config: TableOwnerConfig &
    Pick<CardShoeSettings, "modes"> &
    Pick<GameDefinition, "id" | "kind" | "roomTypes">;
  playerBets: Map<number, HundredBet[]>;
  lastResult?: { settled?: boolean } | null;
  shoeHands?: number;
  shuffleRequested?: boolean;
  baccaratFlying?: boolean;
}
export interface TableOwnerIO {
  broadcast: GameSend;
}
export interface TableOwnerHost {
  table: RoomState;
  io: TableOwnerIO;
}
export interface TableOwnerPlayerHost extends TableOwnerHost {
  session: WalletSession;
  send: GameSend;
}
export type TableOwnerContext = Omit<TableOwnerPlayerHost, "table"> & { table: TableOwnerTable };
export type TableOwnerTableContext = Omit<TableOwnerHost, "table"> & { table: TableOwnerTable };
export interface TableOwnerRequest {
  backgroundEnter?: unknown;
  vipTableMode?: unknown;
  roomId?: unknown;
  betTime?: unknown;
  peekTime?: unknown;
  newShoe?: unknown;
  dealer?: unknown;
  bg?: unknown;
}

export interface CardPayoutSession extends WalletSession {
  ws?: unknown;
}
export interface CardPayoutPayment {
  payout: number;
  realScore: number;
  areaWinningScores: Record<number, number>;
  betOdds?: Record<number, number>;
  credited?: boolean;
  persisted?: boolean;
  notified?: boolean;
}
export interface CardBankerSettlement {
  score: number;
  normalTotalBet: number;
  specialTotalBet: number;
  areas: { bankerType: number; score: number; proportion: number }[];
}
export interface CardPayoutResult {
  areas: number[];
  areaOdds?: object;
  showdownPokers?: object;
  player?: number[];
  banker?: number[];
  settled?: boolean;
  settlements?: Map<number, CardPayoutPayment>;
  cardPayoutTask?: Promise<void>;
  bankerSettlements?: Map<number, CardBankerSettlement>;
  bankerTotalWinLoseMap?: Record<number, number>;
}
export interface CardPayoutReportResult {
  uid: number;
  score: number;
  walletAmount?: number;
  xiaZhuData: number;
  banker?: boolean;
}
export interface CardPayoutReportOptions {
  inning: number;
  publicResult: object;
  details: Record<
    number,
    {
      areaWinningScores: Record<number, number>;
      bankerInningData?: {
        bankerTotalWinLoseMap?: Record<number, number>;
        bankerAreaTotalBet: Record<number, number>;
        bankerInningInfoMap: Record<
          number,
          { dataMap: Record<number, { score: number; proportion: number }> }
        >;
      };
      betDetailTableMap: Record<
        number,
        {
          areaId: number;
          betScore: number;
          realScore: number;
          score: number;
          tax: number;
          odds?: number;
        }
      >;
    }
  >;
}
export interface CardPayoutTable<TResult extends CardPayoutResult = CardPayoutResult> {
  roomId: number;
  roomType: number;
  inning: number;
  agentId?: number;
  lastResult?: TResult | null;
  playerBets: Map<number, HundredBet[]>;
  playerSessions?: Map<number, CardPayoutSession>;
  visitors?: Set<number>;
  remainCardsNum?: number;
  cutIndex?: number;
  hundredSettledInning?: number;
  recordUserCenter?(results: CardPayoutReportResult[], options: CardPayoutReportOptions): unknown;
}
export interface CardPayoutIO {
  wallet?: unknown;
  env?: string;
  forEachPlayer(visit: (session: CardPayoutSession) => void): void;
  sessionFor?(uid: number): CardPayoutSession | undefined;
  sendUser?(uid: number, id: number, payload?: unknown): void;
  send?(socket: object, id: number, payload?: unknown): void;
}
export interface CardPayoutAdapter<
  TTable extends CardPayoutTable<TResult>,
  TResult extends CardPayoutResult,
> {
  calculate(table: TTable, result: TResult, mine: readonly HundredBet[]): CardPayoutPayment;
  snapshot(table: TTable, session: CardPayoutSession): object;
  resultPayload(table: TTable, result: TResult): object;
  record(
    table: TTable,
    result: TResult,
    viewers: ReadonlyMap<number, CardPayoutSession>,
    io: CardPayoutIO,
  ): void;
  bankerAreas: number[][];
}
