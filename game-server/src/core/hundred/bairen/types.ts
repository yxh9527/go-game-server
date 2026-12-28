import type { RoomConfig, RoomState } from "../../../../../shared/types";
import type { GameContext, TableContext, TableIO } from "../../game-types";
import type {
  HundredSettings,
  HundredTable,
  HundredBet,
} from "../types";
import type { SeatFundingSession } from "../../seat/types";
import type { CardPayoutReportOptions } from "../card-shoe/types";
import type { WalletSession } from "../../../wallet/types";
import type { FairTable } from "../../fair/types";

export type BairenWays = Record<number, unknown>;
export interface BairenSettings extends HundredSettings {
  kind: "hundred";
  initialWays(): BairenWays;
}
export interface BairenRules {
  playMode: number;
  gameRoomConfigId: number;
  gameName: string;
  maxBet: number;
  minBet: number;
  betAreaOdds: Readonly<Record<number, number>>;
}
export interface BairenTable extends HundredTable {
  fairCodes?: FairTable["fairCodes"];
  fairPersistence?: FairTable["fairPersistence"];
  kind: "hundred";
  config: BairenSettings;
  cfg: HundredTable["cfg"] & RoomConfig;
  rules: BairenRules;
  state: number;
  playMode: number;
  totalBetsByArea: Record<number, number>;
  hand: {
    deck?: number[];
    settled?: boolean;
    betReserveFactor?: number;
    areaOdds?: Readonly<Record<number, number>>;
  } | null;
  ways: BairenWays;
  boardTypeStats: Record<string, unknown>;
  typeHistory: unknown[];
  systemInningScore: number;
  systemTodayTotalScore: number;
  cardColor: number;
  phaseEndsAt: number;
}
export interface BairenSession extends SeatFundingSession {
  hundredRoomIds?: Set<number>;
  hundredInRoom?: boolean;
  hundredGameId?: string;
  hundredRoomId?: number;
  gameId?: string;
  inRoom?: boolean;
}
export type BairenContext = Omit<GameContext, "table" | "session"> & {
  table: BairenTable;
  session: BairenSession;
};
export type BairenClockContext = Omit<TableContext, "table"> & { table: BairenTable };
export interface BairenRequest {
  currInning?: unknown;
}
export interface BairenSnapshot extends Record<string, unknown> {
  roomType: number;
  roomId: number;
  inning: number;
  state: number;
  points?: number;
  totalBetsByArea: Record<number, number>;
}
/** The shared implementation is strict; concrete hand adapters remain a
 * separate legacy boundary. Keep this caller view tied to actual exports. */
export type BairenEntryEngine = Pick<
  ReturnType<typeof import("./engine").createBairenEngine>,
  | "PHASE"
  | "configuredOdds"
  | "roomSnapshot"
  | "acceptBet"
  | "historyDetail"
  | "historyList"
  | "tick"
>;
export type BairenRulesForRoom<TConfig extends BairenSettings = BairenSettings> = (
  row: RoomConfig,
  config: TConfig,
) => BairenRules;

export interface BairenPhases {
  IDLE: number;
  DEALING: number;
  BETTING: number;
  SHOWDOWN: number;
  SETTLING: number;
  ENDED: number;
  STATS?: number;
  SHUFFLING?: number;
  STOP_BETTING?: number;
  COMPARING?: number;
}
export interface BairenSettlement {
  areaWinningScores: Record<number, number>;
  realScore: number;
  points?: number;
}
export interface BairenCancelRequest {
  roomType?: unknown;
  roomId?: unknown;
  areaIds?: unknown;
}
export interface BairenBetRequest {
  roomType?: unknown;
  roomId?: unknown;
  customData?: unknown;
  params?: unknown;
}
export interface BairenCancelOperation {
  uid: number;
  areas: string;
  serial: number;
  session: BairenSession;
  request: { roomType: number; roomId: number; areaIds: number[] };
}
export interface BairenEngineHand {
  deck?: number[];
  cutCardIndex?: number;
  fairDeal?: {
    cards: readonly number[];
    start: number;
    actions: readonly string[];
    cutPos?: number;
  };
  winningAreas: number[];
  tieAreas?: number[];
  winner?: unknown;
  betReserveFactor?: number;
  areaOdds?: Readonly<Record<number, number>>;
  createdAt?: number;
  cancelTask?: Promise<void> | null;
  /** Pre-reveal pool-control task; blocks tick re-entry while awaiting finance. */
  controlTask?: Promise<void> | null;
  pendingCancel?: BairenCancelOperation;
  cancelSerial?: number;
  settled?: boolean;
  settling?: boolean;
  roadsUpdated?: boolean;
  settlements?: Map<number, BairenSettlement>;
}
export interface BairenEngineSettings extends BairenSettings {
  betBalanceFactor?: number;
  betSeconds?: number;
  revealSeconds?: number;
  settleSeconds?: number;
  nextRoundSeconds?: number;
}
export interface BairenEngineTable extends BairenTable {
  config: BairenEngineSettings;
  hand: BairenEngineHand | null;
  lastResult?: { inning: number; winningAreas: number[]; winner?: unknown };
  consecutiveWinCounts?: Record<string, number>;
  recordUserCenter?(
    results: { uid: number; score: number; xiaZhuData: number }[],
    options: CardPayoutReportOptions,
  ): unknown;
}
export interface BairenEngineIO extends Omit<
  TableIO,
  "send" | "sendUser" | "forEachPlayer" | "sessionFor"
> {
  sendUser?(uid: number, id: number, payload?: unknown): void;
  forEachPlayer?(visit: (session: BairenSession) => void): void;
  sessionFor?(uid: number): BairenSession | undefined;
}
export interface BairenEngineHost {
  table: RoomState;
  io: BairenEngineIO;
  wallet?: unknown;
  session?: WalletSession;
  runtime?: {
    wallet?: unknown;
    env?: string;
    log?: { error(message: string, detail: unknown): void };
  };
  gameConfig?: BairenEngineSettings;
}
export type BairenEngineContext = Omit<BairenEngineHost, "table"> & { table: BairenEngineTable };
export interface BairenEnginePlayerHost extends BairenEngineHost {
  session: BairenSession;
}
export type BairenEnginePlayerContext = BairenEngineContext & { session: BairenSession };
/** The existing per-game hand adapters still use their legacy internals.
 * This contract describes capabilities used by the strict shared algorithm. */
export interface BairenAdapter {
  commitFairHand?(io: BairenEngineIO, table: BairenEngineTable, hand: BairenEngineHand): void;
  finishFairHand?(io: BairenEngineIO, table: BairenEngineTable, viewers: readonly number[]): void;
  phases?: BairenPhases;
  areaIds: readonly number[];
  createHand(table: BairenEngineTable, rng: () => number): BairenEngineHand;
  visibleCards(hand: BairenEngineHand, rules: BairenRules): Record<string, unknown>;
  resultCards(hand: BairenEngineHand): Record<string, unknown>;
  roadSnapshot(table: BairenEngineTable): BairenWays;
  outcome(hand: BairenEngineHand): {
    winningAreas: number[];
    tieAreas: number[];
    lostAreas: number[];
    [field: string]: unknown;
  };
  emptyCards(): Record<string, unknown>;
  showdownTypes(hand: BairenEngineHand): unknown;
  visibleShowdown(visible: Record<string, unknown> | null): unknown;
  updateRoads(table: BairenEngineTable, hand: BairenEngineHand): void;
  beforeRound?(
    table: BairenEngineTable,
    io: BairenEngineIO,
    now: number,
    rng: () => number,
  ): boolean;
  prepareRound?(table: BairenEngineTable, hand: BairenEngineHand): void;
  statistics?(table: BairenEngineTable): Record<string, unknown>;
  snapshotCards?(visible: Record<string, unknown> | null): Record<string, unknown>;
  resultFields?(table: BairenEngineTable, hand: BairenEngineHand): Record<string, unknown>;
  validateBet?(table: BairenEngineTable, totals: ReadonlyMap<number, number>): boolean;
  betNet(hand: BairenEngineHand, bet: HundredBet, odds: Readonly<Record<number, number>>): number;
  /** Resample a hand while keeping currently visible cards fixed. */
  resampleHand?(
    table: BairenEngineTable,
    natural: BairenEngineHand,
    rng: () => number,
  ): BairenEngineHand;
  revealSeconds?(table: BairenEngineTable): number;
  startBetting?: boolean;
  personalResult?: boolean;
  dealSeconds?: number;
  stopSeconds?: number;
  compareSeconds?: number;
}
