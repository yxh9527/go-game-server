// Resident timer ownership is separate from replaceable request-cache logic.
// Its callback reads the current sweep method without retaining its creator.
import type { TournamentDedupState } from "./tournament-dedup-types.ts";
export function ensureTournamentDedupTimer(
  state: Pick<TournamentDedupState, "timerFormat" | "timer" | "sweep">,
  interval: number,
) {
  if (state.timerFormat !== 1) {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    state.timerFormat = 1;
  }
  if (!state.timer) {
    state.timer = setInterval(() => state.sweep!(), interval);
    state.timer.unref?.();
  }
}
