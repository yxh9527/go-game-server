import { CASH_ROOM_TAX } from "../../core/seat/room-fee";
import { seatView } from "./seat-view";

export default {
  id: "blackjack",
  name: "常规二十一点",
  kind: "normal" as const,
  roomTypes: [31],
  hundredOverlayByRoomType: { 31: 60 },
  seatFunding: { default: "carry-wager", byPlayMode: { 1: "wallet" } } as const,
  confRoomType: "bj21",
  minPeople: 1,
  maxPeople: 3,
  seatView,
  defaultCarryMin: 500,
  startDelayMs: 3000,
  incrementalSeatUpdates: true,
};

export function roomRules(row: Record<string, unknown> = {}) {
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(String(row.payload || "{}"));
    if (parsed !== null && typeof parsed === "object") payload = parsed as Record<string, unknown>;
  } catch {}
  const nested = payload.bj21Params;
  const p: Record<string, unknown> = {
    ...payload,
    ...(nested !== null && typeof nested === "object" ? nested : {}),
    ...row,
  };
  const playMode = Number(p.play_mode ?? p.playMode ?? 0);
  if (![0, 1].includes(playMode)) throw new Error("Unsupported blackjack playMode");
  const casino = playMode === 1;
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
  const ante = num("ante", "ante", 100, 1, 100000000);
  const carryMin = num("carry_min", "carryMin", casino ? 0 : 500, casino ? 0 : 1, 100000000000);
  const maxBet = num("max_bet", "maxBet", ante * 100, ante, 10000000000);
  const pairMaxBet = casino ? num("pair_max_bet", "pairMaxBet", maxBet, 0, 10000000000) : 0;
  const notPairMaxBet = casino
    ? num("not_pair_max_bet", "notPairMaxBet", maxBet, 0, 10000000000)
    : 0;
  return {
    ante,
    minBet: ante,
    maxBet,
    gameName: String(
      p.gameName || `${casino ? "赌场" : "常规"}21点(${ante / 100}/${maxBet / 100})`,
    ),
    carryIn: carryMin,
    carryMin,
    carryMax: 0,
    carryDefault: carryMin || ante * 10,
    playMode,
    maxPeople: casino ? 5 : 3,
    gameStartNum: 1,
    gameTime: 28800,
    betTime: num("bet_time", "betTime", 10, 5, 60),
    operateTime: num("operate_time", "operateTime", 10, 5, 60),
    insuranceTime: num("insurance_time", "insuranceTime", 8, 5, 60),
    dealTime: num("deal_time", "dealTime", 4500, 3000, 15000),
    settleTime: num("settle_time", "settleTime", 5000, 5000, 60000),
    pairMinBet: pairMaxBet
      ? num("pair_min_bet", "pairMinBet", Math.min(ante, pairMaxBet), 1, pairMaxBet)
      : 0,
    pairMaxBet,
    notPairMinBet: notPairMaxBet
      ? num("not_pair_min_bet", "notPairMinBet", Math.min(ante, notPairMaxBet), 1, notPairMaxBet)
      : 0,
    notPairMaxBet,
    ...(casino
      ? {
          dealerNo: num("dealer_no", "dealerNo", 8, 1, 100),
          dealerBgNo: num("dealer_bg_no", "dealerBgNo", 4, 1, 100),
          tableClothNo: num("table_cloth_no", "tableClothNo", 4, 1, 100),
          lobbyThumbNo: num("lobby_thumb_no", "lobbyThumbNo", 8, 1, 100),
        }
      : {}),
    observed: true,
    randomSit: !casino,
    banTalk: true,
    banSameIP: false,
    ...CASH_ROOM_TAX,
  };
}
