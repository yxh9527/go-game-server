import type { RoomConfig } from "../../../../shared/types.ts";
import type { BairenRules } from "../../core/bairen-entry-types.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "../../core/bairen-engine-types.ts";
import type { HundredHistoryRow } from "../../core/hundred-history-types.ts";
export type HundredBlackjackPosition = "a" | "b" | "c" | "banker";
export type HundredBlackjackCardType = 1 | 2 | 3 | 4;
export interface HundredBlackjackRank {
  point: number;
  pointAlt: number;
  finalPoint: number;
  cardType: HundredBlackjackCardType;
}
export interface HundredBlackjackStep {
  card: number;
  point: number;
  pointAlt: number;
  cardType: HundredBlackjackCardType;
}
export interface HundredBlackjackAreaInfo {
  area: HundredBlackjackPosition;
  initialCardType: HundredBlackjackCardType;
  cardType: HundredBlackjackCardType;
  finalCards: number[];
  firstPoint: number;
  firstPointAlt: number;
  finalPoint: number;
  supplySteps: HundredBlackjackStep[];
}
export interface HundredBlackjackSettings extends BairenEngineSettings {
  defaultConfigId: number;
  minBet: number;
  maxBet: number;
}
export interface HundredBlackjackRules extends BairenRules {
  roomType: number;
  cutIndex: number;
}
export interface HundredBlackjackShoe {
  cards: number[];
  cursor: number;
  cutIndex: number;
}
export interface HundredBlackjackHand extends BairenEngineHand {
  cards: Record<HundredBlackjackPosition, number[]>;
  blackJackAreaInfos: HundredBlackjackAreaInfo[];
  tieAreas: number[];
  lostAreas: number[];
  shoeStart: number;
  shoeEnd: number;
  pricingPool?: number[];
  createdAt: number;
}
export type HundredBlackjackVisible = Record<string, number[]>;
export interface HundredBlackjackWays extends Record<number, unknown> {
  1: { max: number; ways: Record<number, number[]> };
  2: { max: number; ways: number[][]; aWinCount: number; bWinCount: number; cWinCount: number };
}
export interface HundredBlackjackTable extends BairenEngineTable {
  config: HundredBlackjackSettings;
  rules: HundredBlackjackRules;
  hand: HundredBlackjackHand | null;
  blackjackShoe?: HundredBlackjackShoe;
  ways: HundredBlackjackWays;
  hundredHistory?: HundredHistoryRow[];
}
export interface HundredBlackjackRawRoom extends Pick<
  RoomConfig,
  "play_mode" | "game_room_config_id"
> {
  payload?: unknown;
  hundred_min_bet?: unknown;
  hundred_max_bet?: unknown;
}
export interface HundredBlackjackPayload {
  hundredParams?: Record<string, unknown>;
  playMode?: unknown;
  gameRoomConfigId?: unknown;
  cutIndex?: unknown;
  minBet?: unknown;
  maxBet?: unknown;
  gameName?: unknown;
}
