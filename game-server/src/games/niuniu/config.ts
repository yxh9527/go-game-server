import { PUSH } from "./messages";

export default {
  id: "niuniu",
  name: "棋牌牛牛",
  kind: "normal" as const,
  roomTypes: [24],
  hundredOverlayByRoomType: { 24: 52 },
  seatFunding: "carry-net" as const,
  confRoomType: "qznn",
  minPeople: 2,
  maxPeople: 7,
  seatView: { positionMessages: [PUSH.DEAL, PUSH.SETTLE] },
  defaultCarryMin: 1000,
  startDelayMs: 3000,
  nextHandDelayMs: 10000,
};

export function roomRules(row: Record<string, unknown> = {}, _table: unknown = {}) {
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(String(row.payload || "{}"));
    if (parsed !== null && typeof parsed === "object") payload = parsed as Record<string, unknown>;
  } catch {}
  const nested = payload.qznnParams;
  const p: Record<string, unknown> = {
    ...payload,
    ...(nested !== null && typeof nested === "object" ? nested : {}),
    ...row,
  };
  const num = (
    snake: string,
    camel: string,
    fallback: number,
    min = 0,
    max = Number.MAX_SAFE_INTEGER,
  ): number => {
    const n = Number(p[snake] ?? p[camel]);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const flag = (name: string, fallback: boolean): boolean =>
    p[name] === undefined
      ? fallback
      : p[name] === true || p[name] === 1 || p[name] === "1" || p[name] === "true";
  const mode = num("play_mode", "playMode", 3);
  const ante = num("ante", "ante", 10, 1, 100000000);
  const carry = num("carry_min", "carryMin", 1000, 1, 100000000000);
  const multiples = Array.isArray(p.bettingMultiples)
    ? p.bettingMultiples.filter(
        (n: unknown): n is number =>
          typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= 100,
      )
    : [];
  return {
    playMode: mode,
    ante,
    carryMin: carry,
    carryIn: carry,
    maxPeople: num("max_people", "playerCount", 7, 2, 7),
    gameStartNum: 2,
    seeCardNo: mode === 0 ? 0 : mode === 7 ? 4 : num("see_card_no", "seeCardNo", 4, 3, 4),
    grabBankerPoint: num(
      "grab_banker_point",
      "grabBankerPoint",
      mode === 7 ? carry : Math.max(carry, ante * 300),
      1,
    ),
    grabBankerMax: num("grab_banker_max", "grabBankerMax", 4, 1, 4),
    bettingMultiples: [
      ...new Set(multiples.length ? multiples : mode === 0 ? [1, 6, 9, 12, 15] : [5, 10, 20, 25]),
    ].sort((a, b) => a - b),
    bettingType: 2,
    doubleRule: mode === 0 ? 3 : num("double_rule", "doubleRule", 1, 1, 2),
    specialCode: Array.isArray(p.specialCode)
      ? p.specialCode.filter((n: unknown): n is number => typeof n === "number")
      : [0],
    specialQiLaiCode: Array.isArray(p.specialQiLaiCode)
      ? p.specialQiLaiCode.filter((n: unknown): n is number => typeof n === "number")
      : [0],
    fastLook: flag("fastLook", true),
    doublePoint: flag("doublePoint", true),
    disusePoint: num("disuse_point", "disusePoint", Math.max(0, carry - 100)),
    randomSit: flag("randomSit", true),
    banTalk: flag("banTalk", true),
    banEmulator: flag("banEmulator", false),
    taxType: num("tax_type", "taxType", 0),
    taxPercent: num("tax_percent", "taxPercent", 0, 0, 10000),
    maxTax: num("max_tax", "maxTax", 0),
    grabBankerTime: num("grab_banker_time", "grabBankerTime", 5000, 1000, 30000),
    raiseTime: num("raise_time", "raiseTime", 5000, 1000, 30000),
    fastTime: num("fast_time", "fastTime", 5000, 1000, 30000),
    settleTime: num("settle_time", "settleTime", 10000, 1000, 30000),
  };
}
