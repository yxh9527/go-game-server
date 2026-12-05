import { ZJH_PUSH } from "./messages";

export default {
  id: "zjh",
  name: "炸金花",
  kind: "normal" as const,
  roomTypes: [25],
  hundredOverlayByRoomType: { 25: 51 },
  seatFunding: "carry-wager" as const,
  confRoomType: "ctjh",
  minPeople: 2,
  maxPeople: 7,
  seatView: {
    positionMessages: [ZJH_PUSH.ZHUANG, ZJH_PUSH.INNING_RESULT, ZJH_PUSH.SHOWCARD],
    extraPositionFields: ["bankerPos"],
  },
  betTime: 11,
  defaultAnte: 10,
  defaultCarryMin: 100,
  buyInMultiple: 50,
  startDelayMs: 3000,
  nextHandDelayMs: 8000,
  // Original ZjhBipaiPanel closes itself after three seconds.
  compareAnimationMs: 3500,
  maxRounds: 8,
  forceShowCard: true,
};

// Configuration values are protocol score units (100 = one displayed chip).
// Keep room policy separate from seated players and hand state.
export function roomRules(
  row: Record<string, unknown> = {},
  table: { ante?: number; carryMin?: number } = {},
) {
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(String(row?.payload || "{}"));
    if (parsed !== null && typeof parsed === "object") payload = parsed as Record<string, unknown>;
  } catch {}
  const nested = payload.ctjhParams;
  const params: Record<string, unknown> = {
    ...payload,
    ...(nested !== null && typeof nested === "object" ? nested : {}),
    ...row,
  };
  const number = (
    snake: string,
    camel: string,
    fallback: number,
    min = 0,
    max = Number.MAX_SAFE_INTEGER,
  ): number => {
    const value = Number(params[snake] ?? params[camel]);
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  };
  const flag = (snake: string, camel: string, fallback: boolean): boolean => {
    const value = params[snake] ?? params[camel];
    return value === true || value === 1 || value === "1" || value === "true"
      ? true
      : value === false || value === 0 || value === "0" || value === "false"
        ? false
        : fallback;
  };
  const ante = Number(table.ante) || number("ante", "ante", 10, 1);
  const carryMin = Number(table.carryMin) || number("carry_min", "carryMin", 100, 1);
  const lookTwo = number("play_mode", "playMode", 3) === 2;
  return {
    maxPeople: Math.floor(number("max_people", "maxPeople", 7, 2, 7)),
    disusePoint: number("disuse_point", "disusePoint", Math.max(0, carryMin - ante)),
    gameStartNum: 2,
    randomSit: flag("random_sit", "randomSit", true),
    banTalk: flag("ban_talk", "banTalk", true),
    banEmulator: flag("ban_emulator", "banEmulator", false),
    taxType: number("tax_type", "taxType", lookTwo ? 2 : 0),
    taxPercent: number("tax_percent", "taxPercent", lookTwo ? 500 : 0, 0, 10000),
    maxTax: number("max_tax", "maxTax", 0),
  };
}
