export interface TournamentScheduler {
  timer?: ReturnType<typeof setInterval> | null;
  busy?: boolean;
  work(): unknown | Promise<unknown>;
}
export interface SchedulerLog {
  error?(message: string, detail: string): void;
}
export function ensureTournamentScheduler(loop: TournamentScheduler, log?: SchedulerLog): void {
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
