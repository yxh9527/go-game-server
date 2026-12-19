import type { RoomConfig, PlayerSession } from "../../../../shared/types";
import type {
  CardShoeSettings,
  CardShoeTable,
  CardShoeFields,
  CardShoePrices,
  CardShoeSnapshot,
  HundredBankerHand,
  HundredBankerResult,
} from "../../core/hundred/card-shoe/types";
import type { HundredBet } from "../../core/hundred/types";
import type { TableIO } from "../../core/game-types";

export interface BaccaratSettings extends CardShoeSettings {
  [field: string]: unknown;
  kind: "hundred";
  gameName: string;
  tickCycle: number;
  reshuffleAt: number;
  defaultConfigId: number;
  defaultMaxBet: number;
  sideOdds: Record<number, number[]>;
  peekSeconds: number;
  brightPeekSeconds: number;
  supplyPeekSeconds: number;
  settleSeconds: number;
  shuffleSeconds: number;
}
export interface BaccaratDraw {
  player: number[];
  banker: number[];
  next: number;
}
export interface BaccaratWinner {
  areas: number[];
  p: number;
  b: number;
}
export interface BaccaratPrepared extends BaccaratDraw, HundredBankerHand {
  start: number;
  areaOdds: CardShoePrices;
}
/** Shoe fragment + prepared cards before control mutates; restored on natural revert. */
export interface BaccaratNaturalSnapshot {
  workTail: number[];
  prepared: BaccaratPrepared;
}
export interface BaccaratPayment {
  realScore: number;
  payout: number;
  areaWinningScores: Record<number, number>;
  betOdds: Record<number, number>;
  credited: boolean;
  notified: boolean;
  persisted?: boolean;
}
export interface BaccaratResult extends BaccaratWinner, HundredBankerResult {
  player: number[];
  banker: number[];
  areaOdds?: CardShoePrices;
  settled?: boolean;
  settlements?: Map<number, BaccaratPayment>;
  settlementTask?: Promise<void> | null;
  cardPayoutTask?: Promise<void>;
}
export interface BaccaratRoadEntry {
  winArea: number[];
  isLiPai: boolean;
  p: number;
  b: number;
}
export interface BaccaratTable
  extends CardShoeTable, Omit<CardShoeFields, "ways" | "lastResult" | "cardColor"> {
  config: BaccaratSettings;
  cfg: CardShoeTable["cfg"] & Pick<RoomConfig, "play_mode" | "room_index" | "game_room_config_id">;
  preparedHand?: BaccaratPrepared | null;
  controlNaturalSnapshot?: BaccaratNaturalSnapshot | null;
  lastResult: BaccaratResult | null;
  ways: {
    1: BaccaratRoadEntry[] | { max: number; ways: BaccaratRoadEntry[] };
    9: unknown[] | { type: number; roundNum: number };
  };
  cardColor?: number;
  otherSupply?: boolean;
  shoeHands?: number;
  baccaratFlying?: boolean;
}
export interface BaccaratExposed {
  other: number;
  banker: number;
}
export interface BaccaratPayoutAdapter {
  calculate(
    table: BaccaratTable,
    result: BaccaratResult,
    mine: readonly HundredBet[],
  ): BaccaratPayment;
  resultPayload(table: BaccaratTable, result: BaccaratResult): Record<string, unknown>;
  snapshot(table: BaccaratTable, session: PlayerSession): CardShoeSnapshot;
  record: typeof import("../../core/hundred/card-shoe/history").record;
  bankerAreas: number[][];
}
