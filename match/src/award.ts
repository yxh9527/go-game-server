function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function validateAwardJSON(raw: unknown): void {
  if (!raw) {
    return;
  }
  let ranks: unknown;
  try {
    ranks = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    throw new Error("invalid award json");
  }
  if (!Array.isArray(ranks)) {
    throw new Error("award must be an array");
  }
  const seen = new Set<number>();
  for (const entry of ranks) {
    const rank: unknown = entry;
    if (!isRecord(rank) || !Number.isSafeInteger(Number(rank.rank)) || Number(rank.rank) <= 0) {
      throw new Error("invalid rank");
    }
    if (seen.has(Number(rank.rank))) throw new Error("duplicate award rank");
    seen.add(Number(rank.rank));
    if (!Array.isArray(rank.items)) {
      throw new Error("award items required");
    }
    for (const entry of rank.items) {
      const item: unknown = entry;
      if (!isRecord(item)) throw new Error("invalid reward item");
      if (!Number.isSafeInteger(Number(item.amount)) || Number(item.amount) <= 0)
        throw new Error("reward amount must be a positive integer");
      if (item.kind === "money") {
        if (!item.currency || !item.amount) {
          throw new Error("money reward requires currency and amount");
        }
      } else if (item.kind === "ticket") {
        if (!item.ticketId || !item.amount) {
          throw new Error("ticket reward requires ticketId and amount");
        }
        if (
          !Number.isSafeInteger(Number(item.ticketId)) ||
          Number(item.ticketId) <= 0 ||
          Number(item.amount) > 1000
        )
          throw new Error("ticket reward exceeds transaction limit");
      } else {
        throw new Error(`unknown reward kind ${item.kind}`);
      }
    }
  }
}
