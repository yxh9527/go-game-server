import type { PlayerSession, RoomState } from "../../../shared/types.ts";
import type { GameContext, TableContext, TableIO } from "./game-types.ts";
import type {
  HundredSettings,
  HundredTable,
  HundredCreatedTable,
  HundredBet,
  HundredPhase,
  HundredRequest,
} from "./hundred-types.ts";
import type { TableOwnerConfig, TableOwnerState } from "./hundred-table-owner-types.ts";

export interface CardShoeSettings extends HundredSettings, TableOwnerConfig {
  modeNames: Readonly<Record<number, string>>;
  decks?: number;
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
  kind: "hundred";
  config: CardShoeSettings;
  state: number;
  playMode: number;
  preparedHand?: object | null;
  lastResult?: object | null;
  totalBetsByArea: CardShoeArea[];
}
export interface CardShoeFields {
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
  TConfig extends CardShoeSettings = CardShoeSettings,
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
  migrateTable(table: TTable, config: TConfig): void;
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
