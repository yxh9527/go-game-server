export type HistoryKind =
  "battles" | "hands" | "round" | "room" | "funds" | "tickets" | "matches" | "match" | "replay";
/** Incoming filters may contain numeric strings; normalization owns validation. */
export interface HistoryInput {
  kind?: unknown;
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  page?: unknown;
  size?: unknown;
  roomType?: unknown;
  roomId?: unknown;
  inning?: unknown;
  inningFrom?: unknown;
  inningTo?: unknown;
  sortDesc?: unknown;
  privateRoom?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  allInnings?: unknown;
}
export interface NormalizedHistoryQuery {
  kind: HistoryKind;
  userId: number;
  agentId: number;
  currency: string;
  page: number;
  size: number;
  roomType: number;
  roomId: number;
  inning: number;
  inningFrom: number;
  inningTo: number;
  sortDesc: boolean;
  privateRoom: boolean;
  startTime: number;
  endTime: number;
  allInnings?: true;
}
export type CanonicalHistoryQuery = Omit<NormalizedHistoryQuery, "startTime" | "endTime"> & {
  startTime?: number;
  endTime?: number;
  windowMs?: number;
  rollingEnd?: true;
};
export interface HistoryQueryOptions {
  relativeWindowMs?: unknown;
  rollingEnd?: boolean;
}
/** Only the selected container and an optional total are checked here.
 * Record contents, scores and extra provider metadata remain unknown. */
export interface HistoryEnvelope {
  records?: unknown;
  logs?: unknown;
  matches?: unknown;
  match?: unknown;
  total?: number | null;
  totalScore?: unknown;
  score?: unknown;
  paged?: unknown;
}
export type HistoryResultFor<K extends HistoryKind> = HistoryEnvelope &
  (K extends "funds" | "tickets"
    ? { logs: unknown[] }
    : K extends "matches"
      ? { matches: unknown[] }
      : K extends "match"
        ? { match: object | null }
        : { records: unknown[] });
export type HistoryResult = HistoryResultFor<HistoryKind>;
export interface HistoryQueryState {
  pending: Map<string, Promise<HistoryResult>>;
  owners?: Map<string, number>;
}
export interface HistoryRuntime {
  historyQueries?: HistoryQueryState;
  bus?: unknown;
  gateway?: unknown;
  rpc?: { bus?: unknown; gateway?: unknown };
}
export interface HistoryCache {
  getCache?(key: string): Promise<string | null | undefined>;
  setCache?(key: string, value: string, ttl: number): Promise<unknown>;
}
export interface HistoryGateway {
  getUserCenter?(query: NormalizedHistoryQuery): Promise<unknown>;
}
