import type { CardShoeHistoryDetail } from "./card-shoe-types.ts";
import type { CardPayoutResult } from "./hundred-card-payout-types.ts";
import type { HundredBet } from "./hundred-types.ts";

export type HundredHistoryBetDetail = CardShoeHistoryDetail["betDetailTableMap"][number];
export interface HundredHistoryExtra {
  bankerInningData?: CardShoeHistoryDetail["bankerInningData"];
}
export interface HundredHistoryPublicResult extends Record<string, unknown> {
  showdownPokers?: unknown;
  showdownTypes?: unknown;
  winAreaIds?: number[];
}
export interface HundredHistoryPayment {
  areaWinningScores: Record<number, number>;
  betOdds?: Record<number, number>;
}
export interface HundredHistoryRow {
  inning: number;
  createdAt: number;
  viewers: number[];
  result: HundredHistoryPublicResult;
  personal: Record<number, Record<number, HundredHistoryBetDetail>>;
  extras: Record<number, HundredHistoryExtra>;
}
export interface HundredHistoryTable {
  roomId: number;
  inning: number;
  playerBets: Map<number, HundredBet[]>;
  hundredHistory?: HundredHistoryRow[];
  hand?: { betReserveFactor?: number; areaOdds?: Readonly<Record<number, number>> } | null;
  rules?: { betAreaOdds: Readonly<Record<number, number>> };
}
export interface HundredHistoryResult extends CardPayoutResult {
  showdownTypes?: unknown;
  p?: number;
  b?: number;
}
/** Loaded only through the original dev branch. Production never imports the
 * cache module; tests compare this caller contract with its real exports. */
export interface DevelopmentHundredHistoryExports {
  record(
    table: HundredHistoryTable,
    publicResult: HundredHistoryPublicResult,
    viewers: ReadonlyMap<number, unknown>,
    settlements: ReadonlyMap<number, HundredHistoryPayment>,
    extras?: ReadonlyMap<number, HundredHistoryExtra>,
  ): void;
  list(table: HundredHistoryTable, uid: unknown): { gameRoomId: number; list: number[] };
  detail(table: HundredHistoryTable, uid: unknown, inning: number): CardShoeHistoryDetail | null;
}
