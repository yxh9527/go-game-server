// Client amounts may use display units; all debits use integer score units.
// Never coerce arrays, booleans, empty strings or objects into money.
export function scoreAmount(value: unknown, scale = 1): number {
  if (typeof value !== "number" && typeof value !== "string") return NaN;
  if (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value)) return NaN;
  const number = Number(value),
    scaled = number * scale,
    score = Math.round(scaled);
  if (scale === 1 && !Number.isSafeInteger(number)) return NaN;
  if (number > 0 && score === 0) return NaN;
  if (
    !Number.isFinite(number) ||
    number < 0 ||
    !Number.isSafeInteger(score) ||
    Math.abs(scaled - score) > 0.0000001
  )
    return NaN;
  return score;
}

export function validWager(
  amount: unknown,
  available: unknown,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): amount is number {
  return (
    typeof amount === "number" &&
    typeof available === "number" &&
    Number.isSafeInteger(amount) &&
    amount > 0 &&
    Number.isSafeInteger(available) &&
    available >= amount &&
    amount >= min &&
    amount <= max
  );
}

export function checkedTotal(amounts: Iterable<unknown>): number {
  let total = 0;
  for (const amount of amounts) {
    if (
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      !Number.isSafeInteger(total + amount)
    )
      return NaN;
    total += amount;
  }
  return total;
}

export function beforeWagerDeadline(deadline: unknown, now = Date.now()): boolean {
  // Older resident tables may not have a deadline until their first tick.
  return (
    deadline == null ||
    (typeof deadline === "number" && Number.isFinite(deadline) && now < deadline)
  );
}

// Fixed net odds: a push returns the stake, a loss consumes it, a win earns odds × stake.
export function fixedOddsNet(
  hand: { winningAreas: readonly number[]; tieAreas?: readonly number[] },
  bet: { areaId: number; total: number },
  odds: Readonly<Record<number, number>>,
): number {
  if (hand.tieAreas?.includes(bet.areaId)) return 0;
  return hand.winningAreas.includes(bet.areaId)
    ? Math.floor(bet.total * (Number(odds[bet.areaId]) || 0))
    : -bet.total;
}
