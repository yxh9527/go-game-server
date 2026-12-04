import type { RoomConfig } from "../../../../shared/types.ts";
import type { NiuHand } from "../niuniu/hand.ts";
import type { BairenRules } from "../../core/bairen-entry-types.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "../../core/bairen-engine-types.ts";
import type { HundredHistoryRow } from "../../core/hundred-history-types.ts";
export type HundredNiuPosition = "a" | "b" | "c" | "banker";
export interface HundredNiuMode {
  name: string;
  visibleCount: number;
}
export interface HundredNiuSettings extends BairenEngineSettings {
  modes: Readonly<Record<number, HundredNiuMode>>;
  defaultConfigId: number;
  minBet: number;
  maxBet: number;
}
export interface HundredNiuRules extends BairenRules, HundredNiuMode {
  roomType: number;
  specialPayoutMultiple: number;
}
export interface HundredNiuHand extends BairenEngineHand {
  cards: Record<HundredNiuPosition, number[]>;
  ranks: Record<HundredNiuPosition, NiuHand>;
  dealt: number[];
  publicIndices: Set<number>;
  createdAt: number;
  specialPayoutMultiple?: number;
}
export type HundredNiuVisible = Record<string, number[]>;
export interface HundredNiuWays extends Record<number, unknown> {
  1: { max: number; ways: Record<number, number[]> };
  2: { max: number; ways: number[][]; aWinCount?: number; bWinCount?: number; cWinCount?: number };
}
export interface HundredNiuTable extends BairenEngineTable {
  config: HundredNiuSettings;
  rules: HundredNiuRules;
  hand: HundredNiuHand | null;
  ways: HundredNiuWays;
  hundredHistory?: HundredHistoryRow[];
}
export interface HundredNiuRawRoom extends Pick<RoomConfig, "play_mode" | "game_room_config_id"> {
  payload?: unknown;
  hundred_min_bet?: unknown;
  hundred_max_bet?: unknown;
}
export interface HundredNiuPayload {
  hundredParams?: Record<string, unknown>;
  playMode?: unknown;
  gameRoomConfigId?: unknown;
  minBet?: unknown;
  maxBet?: unknown;
  gameName?: unknown;
  specialPayoutMultiple?: unknown;
}
