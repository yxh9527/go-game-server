export interface TournamentRequestPayload {
  agentId?: unknown;
  matchId?: unknown;
  action?: unknown;
  operation?: unknown;
  [field: string]: unknown;
}
export interface TournamentDedupEntry {
  value: unknown;
  expiresAt: number;
}
export interface TournamentDedupState {
  entries: Map<string, TournamentDedupEntry>;
  pending: Map<string, Promise<unknown>>;
  sweep?: () => void;
  timer?: ReturnType<typeof setInterval> | null;
  timerFormat?: number;
}
export interface TournamentDedupRuntime {
  clock?: () => number;
  tournamentIdempotency?: TournamentDedupState;
}
