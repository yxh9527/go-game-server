// Hall selectors 0/2/8 differ from room wire modes 1/3/9.
export function holdemRoomSettings(row: Record<string, unknown> = {}) {
  row ||= {};
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse((row.payload || "{}") as string) || {};
  } catch {}
  const number = (column: string, field: string, fallback: number): number => {
    const n = Number(row[column] ?? data[field] ?? fallback);
    return Number.isFinite(n) ? n : fallback;
  };
  const truthy = (value: unknown): boolean =>
    value === true || value === 1 || value === "1" || value === "true";
  const bigBlind = number("big_blind", "bigBlind", 20);
  const playMode = number("play_mode", "playMode", 0);
  return {
    smallBlind: number("small_blind", "smallBlind", 10),
    bigBlind,
    playMode,
    criticalFlag: [2, 3].includes(playMode),
    criticalAnte: Number(
      row.critical_ante !== undefined
        ? row.critical_ante
        : data.criticalAnte !== undefined
          ? data.criticalAnte
          : 100,
    ),
    criticalInterval: String(row.critical_interval ?? data.criticalInterval ?? "5-8"),
    straddle: truthy(row.straddle ?? data.straddle ?? false),
    initialBet: number("initial_bet", "initialBet", bigBlind),
    ante: number("ante", "ante", 0),
    roomClassification: number("room_classification", "roomClassification", 2),
    carryMin: number("carry_min", "carryMin", 500),
    aofBet: number("aof_bet", "aofBet", 0),
    seeCardNo: number("see_card_no", "seeCardNo", 3),
    forceShowCard: truthy(row.force_show_card ?? data.forceShowCard ?? false),
  };
}

export function holdemRoomKey(row: Record<string, unknown>) {
  const p = holdemRoomSettings(row);
  return [
    19,
    p.smallBlind,
    p.bigBlind,
    p.straddle,
    p.playMode,
    p.initialBet,
    p.roomClassification,
    p.carryMin,
    p.aofBet,
    p.forceShowCard,
  ].join("/");
}

export function assertHoldemPlayable(
  row: Record<string, unknown>,
  roomType = row?.room_type ?? 19,
) {
  if (Number(roomType) === 101) return;
  const mode = holdemRoomSettings(row).playMode;
  if ([0, 1, 2, 3].includes(mode)) return;
  if ([8, 9].includes(mode)) {
    const rules = holdemRoomSettings(row);
    if (
      !Number.isSafeInteger(rules.aofBet) ||
      rules.aofBet <= 0 ||
      rules.initialBet !== 0 ||
      rules.criticalFlag ||
      !Number.isSafeInteger(rules.carryMin) ||
      rules.carryMin < rules.aofBet
    )
      throw Object.assign(new Error("Invalid AOF fixed wager or minimum buy-in"), { code: 400 });
    return;
  }
  const name = [8, 9].includes(mode) ? "AOF必推" : "该德州";
  throw Object.assign(new Error(`${name}玩法尚未开放`), { code: 503 });
}
