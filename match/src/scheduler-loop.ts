// Resident timer callback owns only the loop and logger. Replacing business
// code updates loop.work without retaining the first application's closure.
export interface TournamentScheduler {
  timerFormat?: number;
  timer?: ReturnType<typeof setInterval> | null;
  busy?: boolean;
  work(): unknown | Promise<unknown>;
}
export interface SchedulerLog {
  error?(message: string, detail: string): void;
}
export function ensureTournamentScheduler(loop: TournamentScheduler, log?: SchedulerLog): void {
  if (loop.timerFormat !== 1) {
    if (loop.timer) clearInterval(loop.timer);
    loop.timer = null;
    loop.timerFormat = 1;
  }
  if (!loop.timer) {
    loop.timer = setInterval(async () => {
      if (loop.busy) return;
      loop.busy = true;
      try {
        await loop.work();
      } catch (error) {
        try {
          log?.error?.(
            "tournament scheduler failed",
            error instanceof Error ? error.message : String(error),
          );
        } catch {}
      } finally {
        loop.busy = false;
      }
    }, 1000);
    loop.timer.unref?.();
  }
}
