import type { RoomConfig } from "../../../../shared/types.ts";
import type { BairenRules } from "../../core/bairen-entry-types.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenEngineSettings,
} from "../../core/bairen-engine-types.ts";
import type { HundredHistoryRow } from "../../core/hundred-history-types.ts";
export interface HundredMahjongRank {
  cardType: number;
  points: number;
  pair: boolean;
  high: number;
}
export interface HundredMahjongSettings extends BairenEngineSettings {
  defaultConfigId: number;
  minBet: number;
  maxBet: number;
}
export interface HundredMahjongRules extends BairenRules {
  roomType: number;
}
export interface HundredMahjongHand extends BairenEngineHand {
  player: number[];
  banker: number[];
  tieAreas: number[];
  lostAreas: number[];
  createdAt: number;
}
export interface HundredMahjongVisible extends Record<string, unknown> {
  playerCards: number[];
  bankerCards: number[];
}
export interface HundredMahjongWays extends Record<number, unknown> {
  1: { max: number; ways: { winArea: number[]; isLiPai: boolean }[] };
}
export interface HundredMahjongTable extends BairenEngineTable {
  config: HundredMahjongSettings;
  rules: HundredMahjongRules;
  hand: HundredMahjongHand | null;
  ways: HundredMahjongWays;
  hundredHistory?: HundredHistoryRow[];
}
export interface HundredMahjongRawRoom extends Pick<
  RoomConfig,
  "play_mode" | "game_room_config_id"
> {
  payload?: unknown;
  hundred_min_bet?: unknown;
  hundred_max_bet?: unknown;
}
export interface HundredMahjongPayload {
  hundredParams?: Record<string, unknown>;
  playMode?: unknown;
  gameRoomConfigId?: unknown;
  minBet?: unknown;
  maxBet?: unknown;
  gameName?: unknown;
}
