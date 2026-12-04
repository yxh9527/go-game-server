import type { GameRuntime } from "./types.ts";
import { createHash } from "node:crypto";
import { ensureTournamentDedupTimer } from "./tournament-dedup-timer.ts";
import type {
  TournamentRequestPayload,
  TournamentDedupRuntime,
  TournamentDedupEntry,
} from "./tournament-dedup-types.ts";

export const TOURNAMENT_DEDUP_TTL_MS = 60 * 60 * 1000;
export const TOURNAMENT_DEDUP_SWEEP_MS = 60 * 1000;

export function tournamentRequestKey(payload: TournamentRequestPayload) {
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return [payload.agentId, payload.matchId, payload.action || payload.operation, digest].join(":");
}

// Only completed request responses expire. Financial journals and occurrence
// identities remain the authority after this disposable cache has been evicted.
export function createTournamentIdempotency(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as TournamentDedupRuntime;
  const state = (runtime.tournamentIdempotency ||= {
    entries: new Map<string, TournamentDedupEntry>(),
    pending: new Map<string, Promise<unknown>>(),
  });
  const now = () => runtime.clock?.() ?? Date.now();
  function sweep() {
    const at = now();
    for (const [key, entry] of state.entries) if (entry.expiresAt <= at) state.entries.delete(key);
  }
  state.sweep = sweep;
  ensureTournamentDedupTimer(state, TOURNAMENT_DEDUP_SWEEP_MS);
  sweep();
  async function run<T>(key: string, work: () => T | PromiseLike<T>): Promise<T> {
    const old = state.entries.get(key);
    if (old && old.expiresAt > now()) return structuredClone(old.value) as T;
    if (old) state.entries.delete(key);
    if (state.pending.has(key)) return structuredClone(await state.pending.get(key)) as T;
    const task = Promise.resolve()
      .then(work)
      .then((value) => {
        state.entries.set(key, {
          value: structuredClone(value),
          expiresAt: now() + TOURNAMENT_DEDUP_TTL_MS,
        });
        return value;
      });
    state.pending.set(key, task);
    try {
      return structuredClone(await task);
    } finally {
      if (state.pending.get(key) === task) state.pending.delete(key);
    }
  }
  return { run, sweep };
}
