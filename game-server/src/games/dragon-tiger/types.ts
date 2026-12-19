import type { RoomConfig, PlayerSession } from "../../../../shared/types";
import type {
  CardShoeSettings,
  CardShoeTable,
  CardShoeFields,
  CardShoePrice,
  CardShoeSnapshot,
  HundredBankerHand,
  HundredBankerResult,
} from "../../core/hundred/card-shoe/types";
import type { HundredBet } from "../../core/hundred/types";
import type { TableIO } from "../../core/game-types";

export interface DragonTigerSettings extends CardShoeSettings {
  kind: "hundred";
  gameName: string;
  reshuffleAt: number;
  defaultConfigId: number;
  defaultMaxBet: number;
  peekSeconds: number;
  brightPeekSeconds: number;
  settleSeconds: number;
  shuffleSeconds: number;
}
export interface DragonTigerPrice extends CardShoePrice {
  id: number;
  odds: number;
}
export type DragonTigerPrices = Record<number, DragonTigerPrice>;
export interface DragonTigerWinner {
  areas: number[];
  d: number;
  t: number;
  result: 0 | 1 | 2;
}
export interface DragonTigerPrepared extends HundredBankerHand {
  dragon: number;
  tiger: number;
  next: number;
  areaOdds: DragonTigerPrices;
}
/** Shoe fragment + prepared cards before control mutates; restored on natural revert. */
export interface DragonTigerNaturalSnapshot {
  workTail: number[];
  prepared: DragonTigerPrepared;
}
export interface DragonTigerPayment {
  realScore: number;
  payout: number;
  areaWinningScores: Record<number, number>;
  betOdds: Record<number, number>;
  credited: boolean;
  notified: boolean;
  persisted?: boolean;
}
export interface DragonTigerResult extends DragonTigerWinner, HundredBankerResult {
  areaOdds: DragonTigerPrices;
  showdownPokers: { dragon: number[]; tiger: number[] };
  showdownTypes: { dragon: number; tiger: number };
  settled?: boolean;
  settlements?: Map<number, DragonTigerPayment>;
  settlementTask?: Promise<void> | null;
  cardPayoutTask?: Promise<void>;
}
export interface DragonTigerRoadEntry {
  result: 0 | 1 | 2;
  winArea: number[];
}
export interface DragonTigerTable
  extends CardShoeTable, Omit<CardShoeFields, "ways" | "lastResult"> {
  config: DragonTigerSettings;
  cfg: CardShoeTable["cfg"] & Pick<RoomConfig, "play_mode" | "room_index" | "game_room_config_id">;
  preparedHand?: DragonTigerPrepared | null;
  controlNaturalSnapshot?: DragonTigerNaturalSnapshot | null;
  lastResult: DragonTigerResult | null;
  ways: {
    1: DragonTigerRoadEntry[] | { max?: number; ways?: DragonTigerRoadEntry[] } | undefined;
    9: unknown[] | { type: number; roundNum: number };
  };
  shoeHands?: number;
  baccaratFlying?: boolean;
  systemInningScore?: number;
  systemTodayTotalScore?: number;
}
export interface DragonTigerPayoutAdapter {
  calculate(
    table: DragonTigerTable,
    result: DragonTigerResult,
    mine: readonly HundredBet[],
  ): DragonTigerPayment;
  resultPayload(table: DragonTigerTable, result: DragonTigerResult): object;
  snapshot(table: DragonTigerTable, session: PlayerSession): CardShoeSnapshot;
  record: typeof import("../../core/hundred/card-shoe/history").record;
  bankerAreas: number[][];
}
