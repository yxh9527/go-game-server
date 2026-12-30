import type {
  HistoryKind,
  HistoryInput,
  NormalizedHistoryQuery,
  CanonicalHistoryQuery,
  HistoryQueryOptions,
  HistoryResult,
  HistoryResultFor,
  HistoryEnvelope,
  HistoryRuntime,
  HistoryQueryState,
  HistoryCache,
  HistoryGateway,
} from "./types";
import { createHash } from "node:crypto";

const kinds: ReadonlySet<string> = new Set([
  "battles",
  "hands",
  "round",
  "room",
  "funds",
  "tickets",
  "matches",
  "match",
  "replay",
]);
const isKind = (value: unknown): value is HistoryKind =>
  typeof value === "string" && kinds.has(value);
const invalid = () => Object.assign(new Error("无效历史查询参数"), { status: 400 });
const roomInstanceId = (value: unknown): string => {
  if (value == null || value === "") return "";
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  )
    throw invalid();
  return value.toLowerCase();
};
function integer(value: unknown, fallback: number | undefined, min: number, max: number): number {
  if (value == null) value = fallback;
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value)))
    throw invalid();
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw invalid();
  return n;
}
function boolean(value: unknown, fallback: boolean): boolean {
  if (value == null) return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw invalid();
}
function normalize(value: unknown): NormalizedHistoryQuery {
  const input = value as HistoryInput | null | undefined;
  if (
    !isKind(input?.kind) ||
    typeof input.currency !== "string" ||
    !/^[A-Z0-9]{1,12}$/.test(input.currency)
  )
    throw invalid();
  const query: NormalizedHistoryQuery = {
    kind: input.kind,
    userId: integer(input.userId, 0, 1, 4294967295),
    agentId: integer(input.agentId, undefined, 0, 4294967295),
    currency: input.currency,
    page: integer(input.page, 1, 1, 1000),
    size: integer(input.size, 20, 1, 100),
    roomType: integer(input.roomType, 0, 0, 10000),
    roomId: integer(input.roomId, 0, 0, Number.MAX_SAFE_INTEGER),
    roomInstanceId: roomInstanceId(input.roomInstanceId),
    inning: integer(input.inning, 0, 0, Number.MAX_SAFE_INTEGER),
    inningFrom: integer(input.inningFrom, 0, 0, Number.MAX_SAFE_INTEGER),
    inningTo: integer(input.inningTo, 0, 0, Number.MAX_SAFE_INTEGER),
    sortDesc: boolean(input.sortDesc, true),
    privateRoom: boolean(input.privateRoom, false),
    startTime: integer(input.startTime, 0, 1, Number.MAX_SAFE_INTEGER),
    endTime: integer(input.endTime, 0, 1, Number.MAX_SAFE_INTEGER),
  };
  if (boolean(input.allInnings, false)) {
    if (
      query.kind !== "replay" ||
      query.roomId <= 0 ||
      query.page !== 1 ||
      ![0, 19, 101].includes(query.roomType)
    )
      throw invalid();
    query.allInnings = true;
  }
  if (
    (query.page - 1) * query.size >= 10000 ||
    query.endTime < query.startTime ||
    query.endTime - query.startTime > 30 * 86400000 ||
    (query.inningFrom && query.inningTo && query.inningFrom > query.inningTo)
  )
    throw invalid();
  return query;
}
function validResult(input: unknown, kind: HistoryKind): input is HistoryResult {
  const value = input as
    (HistoryEnvelope & { error?: unknown; success?: unknown; code?: unknown }) | null | undefined;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.error ||
    value.success === false ||
    (value.code != null && value.code !== 0)
  )
    return false;
  if (
    value.total != null &&
    (typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0)
  )
    return false;
  if (kind === "funds" || kind === "tickets") return Array.isArray(value.logs);
  if (kind === "matches") return Array.isArray(value.matches);
  if (kind === "match")
    return (
      Object.hasOwn(value, "match") &&
      (value.match === null || (typeof value.match === "object" && !Array.isArray(value.match)))
    );
  return Array.isArray(value.records);
}
function pendingHoldemSummary(query: NormalizedHistoryQuery, result: HistoryResult) {
  if (query.kind !== "battles" || query.roomType !== 19 || !Array.isArray(result.records))
    return false;
  return result.records.some((row) => {
    if (!row?.roomInstanceId) return false;
    const highlights = row.room?.roomResults;
    return row.aggregate?.roomSummaryPending || !Array.isArray(highlights) || !highlights.length;
  });
}
function emptyResult(kind: HistoryKind): HistoryResult {
  if (kind === "funds" || kind === "tickets") return { logs: [], total: 0, paged: true };
  if (kind === "matches") return { matches: [], totalScore: 0 };
  if (kind === "match") return { match: null };
  return { records: [], total: 0, totalScore: 0, paged: true };
}

// Only authenticated, normalized server-side queries are passed here. This is
// a short-lived request result cache, never a second materialized history.
export function queryHistory<K extends HistoryKind>(
  runtime: HistoryRuntime,
  input: HistoryInput & { kind: K },
  options?: HistoryQueryOptions,
): Promise<HistoryResultFor<K>>;
export function queryHistory(
  runtime: HistoryRuntime,
  input: unknown,
  options?: HistoryQueryOptions,
): Promise<HistoryResult>;
export async function queryHistory(
  runtime: HistoryRuntime,
  input: unknown,
  { relativeWindowMs, rollingEnd = false }: HistoryQueryOptions = {},
): Promise<HistoryResult> {
  const query = normalize(input);
  const canonical: CanonicalHistoryQuery = { ...query };
  if (typeof rollingEnd !== "boolean") throw invalid();
  if (relativeWindowMs != null) {
    const window = integer(relativeWindowMs, 0, 1, 30 * 86400000);
    if (query.endTime - query.startTime !== window || rollingEnd) throw invalid();
    delete canonical.startTime;
    delete canonical.endTime;
    canonical.windowMs = window;
  } else if (rollingEnd) {
    // Keep the original start, including the China calendar-day boundary.
    // Explicit end dates always keep their exact value in the key.
    delete canonical.endTime;
    canonical.rollingEnd = true;
  }
  // Old grouped responses contain only the last hand and cannot reconstruct
  // the viewer's insurance net. Leave unrelated history caches in place.
  const prefix = query.kind === "hands" || query.kind === "round"
    ? "history-query:v5:"
    : query.kind === "battles" && query.roomType === 19
      ? "history-query:v4:" : "history-query:v3:";
  const key = prefix + createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  const state: HistoryQueryState = (runtime.historyQueries ||= {
    pending: new Map<string, Promise<HistoryResult>>(),
  });
  state.owners ||= new Map<string, number>();
  if (state.pending.has(key)) return state.pending.get(key)!;
  const owner = [query.agentId, query.userId, query.currency].join(":");
  if (state.pending.size >= 32 || (state.owners.get(owner) || 0) >= 4)
    throw Object.assign(new Error("历史查询繁忙，请稍后重试"), { status: 503 });
  // Cache/RPC instances are installed by the existing resident host.
  const bus = (runtime.rpc?.bus || runtime.bus) as HistoryCache | undefined,
    gateway = (runtime.gateway || runtime.rpc?.gateway) as HistoryGateway | undefined;
  const task = (async () => {
    try {
      const raw = await bus?.getCache?.(key);
      if (raw) {
        const value: unknown = JSON.parse(raw);
        if (validResult(value, query.kind) && !pendingHoldemSummary(query, value)) return value;
      }
    } catch {}
    if (!gateway?.getUserCenter)
      throw Object.assign(new Error("正式历史查询未配置"), { status: 503 });
    const value = await gateway.getUserCenter(query);
    if (!validResult(value, query.kind)) return emptyResult(query.kind);
    if (pendingHoldemSummary(query, value)) return value;
    try {
      await bus?.setCache?.(key, JSON.stringify(value), 180);
    } catch {}
    return value;
  })();
  state.pending.set(key, task);
  state.owners.set(owner, (state.owners.get(owner) || 0) + 1);
  try {
    return await task;
  } finally {
    if (state.pending.get(key) === task) state.pending.delete(key);
    const count = (state.owners.get(owner) || 1) - 1;
    if (count) state.owners.set(owner, count);
    else state.owners.delete(owner);
  }
}
