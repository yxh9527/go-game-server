import type { RoomState } from "../../../shared/types.ts";
import type {
  BairenTable,
  BairenSettings,
  BairenSession,
  BairenRules,
  BairenWays,
} from "./bairen-entry-types.ts";
import type { HundredBet } from "./hundred-types.ts";
import type { TableIO } from "./game-types.ts";
import type { CardPayoutReportOptions } from "./hundred-card-payout-types.ts";
import type { WalletSession } from "../wallet/types.ts";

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
  winningAreas: number[];
  tieAreas?: number[];
  winner?: unknown;
  betReserveFactor?: number;
  areaOdds?: Readonly<Record<number, number>>;
  createdAt?: number;
  cancelTask?: Promise<void> | null;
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
  betNet?(hand: BairenEngineHand, bet: HundredBet, odds: Readonly<Record<number, number>>): number;
  revealSeconds?(table: BairenEngineTable): number;
  startBetting?: boolean;
  personalResult?: boolean;
  dealSeconds?: number;
  stopSeconds?: number;
  compareSeconds?: number;
  settleSeconds?: number;
}
