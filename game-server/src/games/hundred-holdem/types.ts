import type { RoomConfig } from "../../../../shared/types.ts";
import type { PokerRank } from "../holdem/cards.ts";
import type { BairenRules } from "../../core/bairen-entry-types.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "../../core/bairen-engine-types.ts";
import type { HundredHistoryRow } from "../../core/hundred-history-types.ts";
export interface HundredHoldemMode {
  name: string;
  theme: string[];
  boardCards: number;
  privateCards: boolean;
}
export interface HundredHoldemSettings extends BairenEngineSettings {
  modes: Readonly<Record<number, HundredHoldemMode>>;
  fallbackOdds: Readonly<Record<number, number>>;
  defaultConfigId: number;
  maxBet: number;
  minBet: number;
}
export interface HundredHoldemRules extends BairenRules, HundredHoldemMode {
  roomType: number;
}
export interface HundredHoldemHand extends BairenEngineHand {
  banker: number[];
  player: number[];
  board: number[];
  bankerRank: PokerRank;
  playerRank: PokerRank;
  boardRank: PokerRank;
  winner: "player" | "banker" | "tie" | "board";
  dealt: number[];
  publicIndices: Set<number>;
  createdAt: number;
}
export interface HundredHoldemVisible extends Record<string, unknown> {
  bankerCards: number[];
  playerCards: number[];
  publicCards: number[];
}
export interface HundredHoldemRoad {
  max: number;
  ways: number[];
}
export interface HundredHoldemWays extends Record<number, unknown> {
  1: HundredHoldemRoad | { winner: string }[];
  2: HundredHoldemRoad;
  3: HundredHoldemRoad;
}
export interface HundredHoldemTable extends BairenEngineTable {
  config: HundredHoldemSettings;
  rules: HundredHoldemRules;
  hand: HundredHoldemHand | null;
  ways: HundredHoldemWays;
  typeHistory: number[];
  boardTypeStats: Record<number, number>;
  hundredHistory?: HundredHistoryRow[];
}
export interface HundredHoldemRawRoom extends Pick<
  RoomConfig,
  "play_mode" | "game_room_config_id"
> {
  payload?: unknown;
  bet_area_odds?: unknown;
  hundred_max_bet?: unknown;
  hundred_min_bet?: unknown;
}
export interface HundredHoldemPayload {
  hundredParams?: Record<string, unknown>;
  playMode?: unknown;
  gameRoomConfigId?: unknown;
  gameName?: unknown;
  betAreaOdds?: unknown;
  bet_area_odds?: unknown;
  maxBet?: unknown;
  minBet?: unknown;
  hundredMaxBet?: unknown;
  hundredMinBet?: unknown;
}
export type HundredHoldemRuleDefaults = Partial<
  Pick<HundredHoldemSettings, "minBet" | "maxBet" | "fallbackOdds">
> &
  Omit<HundredHoldemPayload, "minBet" | "maxBet">;
