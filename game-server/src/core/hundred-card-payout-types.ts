import type { HundredBet } from "./hundred-types.ts";
import type { WalletSession } from "../wallet/types.ts";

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
