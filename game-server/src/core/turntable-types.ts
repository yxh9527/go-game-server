import type { RoomConfig } from "../../../shared/types.ts";
import type { BairenRules } from "./bairen-entry-types.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "./bairen-engine-types.ts";
import type { HundredHistoryRow } from "./hundred-history-types.ts";
export type TurntableKey = "bcbm" | "slwh" | "fqzs" | "mjzl" | "qwby";
export interface TurntableProfile {
  key: TurntableKey;
  name: string;
  configId: number;
  outer: number[];
  inner: number[];
  odds: number[];
}
export interface TurntableSettings extends BairenEngineSettings {
  defaultConfigId: number;
  minBet: number;
  maxBet: number;
}
export interface TurntableRules extends BairenRules {
  roomType: number;
  key: TurntableKey;
  defaultOuter: number[];
  defaultInner: number[];
}
export interface TurntableHand extends BairenEngineHand {
  outerIndex: number;
  innerIndex: number;
  outerValue: number;
  innerValue: number;
  nextInner: number[];
  tieAreas: number[];
  areaOdds: Record<number, number>;
}
export interface TurntableWays extends Record<number, unknown> {
  1: { max: number; ways: number[] };
  2: {
    max: number;
    ways: { innerValue: number; outerValue: number }[];
    winCountMap?: Record<number, number>;
  };
}
export interface TurntableTable extends BairenEngineTable {
  config: TurntableSettings;
  rules: TurntableRules;
  hand: TurntableHand | null;
  ways: TurntableWays;
  defaultOuter: number[];
  defaultInner: number[];
  outerIndex: number;
  innerIndex: number;
  consecutiveWinCounts: Record<number, number>;
  hundredHistory?: HundredHistoryRow[];
}
export interface TurntableRawRoom extends Pick<RoomConfig, "room_type" | "game_room_config_id"> {
  payload?: unknown;
  hundred_min_bet?: unknown;
  hundred_max_bet?: unknown;
}
export interface TurntablePayload extends Record<string, unknown> {
  hundredParams?: Record<string, unknown>;
  betAreaOdds?: Readonly<Record<number, unknown>>;
  minBet?: unknown;
  maxBet?: unknown;
  gameName?: unknown;
  defaultOuter?: unknown;
  defaultInner?: unknown;
}
