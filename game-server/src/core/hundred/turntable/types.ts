import type { RoomConfig } from "../../../../../shared/types";
import type {
  BairenRules,
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "../bairen/types";
import type { HundredHistoryRow } from "../types";
export type TurntableKey = "bcbm" | "slwh" | "fqzs" | "mjzl" | "qwby";
export interface TurntableProfile {
  key: TurntableKey;
  outer: readonly number[];
  inner: readonly number[];
  odds: readonly number[];
}
export interface TurntableSettings extends BairenEngineSettings {
  name: string;
  profile: TurntableProfile;
  defaultConfigId: number;
  minBet: number;
  maxBet: number;
  revealSeconds: number;
  settleSeconds: number;
  lowOddsLimits: readonly { below: number; minBet: number }[];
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
