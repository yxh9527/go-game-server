export function decodeParams(value: unknown): Record<string, string> {
  if (typeof value !== "string" || !value) {
    return {};
  }
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    return Object.fromEntries(new URLSearchParams(decoded).entries());
  } catch {
    return {};
  }
}

export function num<F extends number | undefined>(value: unknown, fallback: F): number | F {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function asMs(value: unknown): number {
  const n = num(value, 0);
  if (!n) {
    return 0;
  }
  return n < 1e12 ? n * 1000 : n;
}

export function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}
