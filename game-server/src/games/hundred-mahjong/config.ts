import type {
  HundredMahjongSettings,
  HundredMahjongRules,
  HundredMahjongRawRoom,
  HundredMahjongPayload,
} from "./types";
import type { BairenSettings } from "../../core/hundred/bairen/types";
const defaultPlayMode = 1;
export default {
  id: "hundred-mahjong",
  name: "百人麻将",
  kind: "hundred" as const,
  roomTypes: [62],
  defaultPlayMode,
  confRoomType: 62,
  defaultConfigId: 6201,
  minBet: 100,
  maxBet: 1000000000,
  betSeconds: 20,
  revealSeconds: 3,
  nextRoundSeconds: 5,
  rejectZeroOdds: true,
  initialWays: () => ({ 1: { max: 100, ways: [] } }),
} satisfies HundredMahjongSettings;
export function roomRules(
  row: HundredMahjongRawRoom = {},
  config: BairenSettings | Partial<HundredMahjongSettings> = {},
): HundredMahjongRules {
  let payload: HundredMahjongPayload = {};
  try {
    payload = (
      typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload || {}
    ) as HundredMahjongPayload;
  } catch {}
  const params = { ...payload, ...payload.hundredParams };
  const mode = Number(row.play_mode ?? params.playMode ?? defaultPlayMode);
  if (![0, 1].includes(mode)) throw new Error("Unsupported hundred Mahjong playMode=" + mode);
  const positive = (n: unknown, fallback: number): number =>
    Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : fallback;
  return {
    playMode: defaultPlayMode,
    roomType: 62,
    gameName: String(params.gameName || "百人麻将"),
    gameRoomConfigId: Number(row.game_room_config_id ?? params.gameRoomConfigId ?? 6201),
    minBet: positive(
      row.hundred_min_bet ?? params.minBet,
      (config.minBet as number | undefined) || 100,
    ),
    maxBet: positive(
      row.hundred_max_bet ?? params.maxBet,
      (config.maxBet as number | undefined) || 1000000000,
    ),
    betAreaOdds: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [i + 1, -1])),
  };
}
