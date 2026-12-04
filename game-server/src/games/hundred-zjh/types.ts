import type { RoomConfig } from "../../../../shared/types.ts";
import type { ZjhRank } from "../zjh/hand.ts";
import type { BairenRules } from "../../core/bairen-entry-types.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "../../core/bairen-engine-types.ts";
import type { HundredHistoryRow } from "../../core/hundred-history-types.ts";
export interface HundredZjhMode {
  name: string;
  redCards: number;
  blackCards: number;
}
export interface HundredZjhSettings extends BairenEngineSettings {
  modes: Readonly<Record<number, HundredZjhMode>>;
  defaultConfigId: number;
  minBet: number;
  maxBet: number;
}
export interface HundredZjhRules extends BairenRules, HundredZjhMode {
  roomType: number;
}
export interface HundredZjhHand extends BairenEngineHand {
  red: number[];
  black: number[];
  redRank: ZjhRank;
  blackRank: ZjhRank;
  winner: "hong" | "hei";
  winningType: number;
  dealt: number[];
  publicIndices: Set<number>;
  createdAt: number;
}
export interface HundredZjhVisible extends Record<string, unknown> {
  bankerCards: number[];
  playerCards: number[];
}
export interface HundredZjhRoadEntry {
  heiHong: boolean;
  paiXing: number;
}
export interface HundredZjhWays extends Record<number, unknown> {
  1: { max: number; targetValue: unknown[]; ways: HundredZjhRoadEntry[] };
}
export interface HundredZjhTable extends BairenEngineTable {
  config: HundredZjhSettings;
  rules: HundredZjhRules;
  hand: HundredZjhHand | null;
  ways: HundredZjhWays;
  hundredHistory?: HundredHistoryRow[];
}
export interface HundredZjhRawRoom extends Pick<RoomConfig, "play_mode" | "game_room_config_id"> {
  payload?: unknown;
  hundred_min_bet?: unknown;
  hundred_max_bet?: unknown;
}
export interface HundredZjhPayload {
  hundredParams?: Record<string, unknown>;
  playMode?: unknown;
  gameRoomConfigId?: unknown;
  minBet?: unknown;
  maxBet?: unknown;
  gameName?: unknown;
}
export interface RankedHundredZjhHand {
  cards: number[];
  strength: number;
  type: number;
  bucket: number;
}
export interface AvailableHundredZjhHand extends RankedHundredZjhHand {
  unknown: number[];
}
