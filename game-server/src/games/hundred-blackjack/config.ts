import type {
  HundredBlackjackSettings,
  HundredBlackjackRules,
  HundredBlackjackRawRoom,
  HundredBlackjackPayload,
} from "./types";
import type { BairenSettings } from "../../core/hundred/bairen/types";
const defaultPlayMode = 0;
export default {
  id: "hundred-blackjack",
  name: "百人二十一点",
  kind: "hundred" as const,
  roomTypes: [60],
  defaultPlayMode,
  confRoomType: 60,
  defaultConfigId: 6001,
  minBet: 100,
  maxBet: 1000000000,
  betSeconds: 20,
  revealSeconds: 5,
  nextRoundSeconds: 3,
  rejectZeroOdds: true,
  initialWays: () => ({
    1: { max: 100, ways: { 1: [], 2: [], 3: [] } },
    2: { max: 100, ways: [], aWinCount: 0, bWinCount: 0, cWinCount: 0 },
  }),
} satisfies HundredBlackjackSettings;
export function roomRules(
  row: HundredBlackjackRawRoom = {},
  config: BairenSettings | Partial<HundredBlackjackSettings> = {},
): HundredBlackjackRules {
  let payload: HundredBlackjackPayload = {};
  try {
    payload = (
      typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload || {}
    ) as HundredBlackjackPayload;
  } catch {}
  const params = { ...payload, ...payload.hundredParams };
  const playMode = Number(row.play_mode ?? params.playMode ?? defaultPlayMode);
  if (playMode !== 0) throw new Error("Unsupported hundred Blackjack playMode=" + playMode);
  const positive = (n: unknown, fallback: number): number =>
    Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : fallback;
  const cutIndex = Number(params.cutIndex ?? 262);
  if (!Number.isInteger(cutIndex) || cutIndex < 8 || cutIndex > 292)
    throw new Error("Invalid hundred Blackjack cutIndex");
  return {
    playMode,
    roomType: 60,
    cutIndex,
    gameRoomConfigId: Number(row.game_room_config_id ?? params.gameRoomConfigId ?? 6001),
    minBet: positive(
      row.hundred_min_bet ?? params.minBet,
      (config.minBet as number | undefined) || 100,
    ),
    maxBet: positive(
      row.hundred_max_bet ?? params.maxBet,
      (config.maxBet as number | undefined) || 1000000000,
    ),
    gameName: String(params.gameName || "百人21点"),
    betAreaOdds: Object.fromEntries([1, 2, 3, 4, 5, 6].map((id) => [id, 1])),
  };
}
