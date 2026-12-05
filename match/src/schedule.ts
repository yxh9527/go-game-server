import type {
  MatchOrchestrationRow,
  MatchOrchestrationState,
  MatchOrchestrationWork,
  MatchTransactionContext,
  MatchNotifyContext,
  MatchFlushContext,
  MatchSaveScheduleContext,
  MatchScheduleDraft,
  MatchScheduleInput,
  MatchTickContext,
  MatchLifecycleError,
} from "./types";
export interface MatchSchedule {
  id: number | string;
  schedule_kind: string;
  start_time?: number | string;
  timezone?: string;
  daily_time?: string;
}
export interface ScheduleSlot {
  key: string;
  startTime: number;
}
const formatters = new Map<string | undefined, Intl.DateTimeFormat>();
function formatter(zone: string | undefined): Intl.DateTimeFormat {
  if (!formatters.has(zone))
    formatters.set(
      zone,
      new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }),
    );
  return formatters.get(zone)!;
}
export function localDate(at: number | Date, zone: string | undefined): string {
  const p = Object.fromEntries(
    formatter(zone)
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return p.year + "-" + p.month + "-" + p.day;
}
export function dailyInstant(date: string, time: string, zone: string | undefined): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)) {
    throw new Error("invalid daily date/time");
  }
  const target = date + "T" + time + (time.length === 5 ? ":00" : "");
  const naive = Date.parse(target + "Z");
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 19) !== target)
    throw new Error("invalid calendar date");
  const candidates = new Set<number>();
  // Sample both sides of DST changes, then validate the actual wall clock.
  for (const hours of [-36, -12, 0, 12, 36]) {
    const sample = naive + hours * 3600000;
    const p = Object.fromEntries(
      formatter(zone)
        .formatToParts(sample)
        .map((p) => [p.type, p.value]),
    );
    const wall =
      p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute + ":" + p.second;
    const candidate = naive - (Date.parse(wall + "Z") - sample);
    const c = Object.fromEntries(
      formatter(zone)
        .formatToParts(candidate)
        .map((p) => [p.type, p.value]),
    );
    const actual =
      c.year + "-" + c.month + "-" + c.day + "T" + c.hour + ":" + c.minute + ":" + c.second;
    if (actual === target) candidates.add(candidate);
  }
  // Ambiguous clocks select the first occurrence; nonexistent clocks are explicit.
  if (!candidates.size) throw new Error("daily start time does not exist in configured timezone");
  return Math.min(...Array.from(candidates, Number));
}
export function scheduleSlot(
  schedule: MatchSchedule,
  now = Date.now(),
  nextDay = false,
): ScheduleSlot {
  if (schedule.schedule_kind === "once") {
    const at = Number(schedule.start_time);
    if (!Number.isSafeInteger(at) || at <= 0)
      throw new Error("start_time must be epoch milliseconds");
    return { key: String(schedule.id) + ":once", startTime: at };
  }
  if (schedule.schedule_kind !== "daily") throw new Error("invalid schedule_kind");
  let date = localDate(now, schedule.timezone);
  if (nextDay)
    date = new Date(Date.parse(date + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
  return {
    key: String(schedule.id) + ":" + date,
    startTime: dailyInstant(date, schedule.daily_time ?? "", schedule.timezone),
  };
}

export function notifyTournament(
  row: MatchOrchestrationRow,
  state: MatchOrchestrationState,
  context: MatchNotifyContext,
): void {
  const { tournamentSnapshot } = context;
  const players = tournamentSnapshot(row, state).players;
  row.current_player = players.length;
  row.current_live_player = players.filter((p) => p.status === 4).length;
  state.seq = (state.seq || 0) + 1;
  // Full snapshots supersede older undelivered projections. A Redis outage
  // must not grow an unbounded quadratic list of complete player rosters.
  state.outbox = state.outbox.filter((e) => e.event !== "match_snapshot");
  state.outbox.push({
    id: state.seq,
    event: "match_snapshot",
    data: JSON.stringify(tournamentSnapshot(row, state)),
  });
}

export async function runMatchTransaction<T>(
  id: unknown,
  work: MatchOrchestrationWork<T>,
  context: MatchTransactionContext,
): Promise<T> {
  const { repo, fail } = context;
  id = Number(id);
  if (!Number.isSafeInteger(id) || (id as number) <= 0) throw fail(400, "invalid match id");
  const result = await repo.withMatch(id, async (tx) => ({ value: await work(tx.row, tx.state) }));
  if (!result) throw fail(404, "比赛不存在");
  return result.value;
}

export async function flushTournamentOutbox(id: unknown, context: MatchFlushContext) {
  const { withMatch, runtime } = context;
  await withMatch(id, async (_row, state) => {
    while (state.outbox.length) {
      const e = state.outbox[0]!;
      await runtime.bus.publish("match", JSON.stringify({ event: e.event, data: e.data }));
      state.outbox.shift();
    }
  });
}

export async function saveTournamentSchedule(
  id: unknown,
  body: MatchScheduleInput,
  context: MatchSaveScheduleContext,
) {
  const { amount, repo, matches, scheduleSlot, now, fail } = context;
  const row: MatchScheduleDraft = {
    agent_id: amount(body.agent_id, "agent_id"),
    schedule_kind: body.schedule_kind,
    timezone: body.timezone || "Asia/Shanghai",
    daily_time: body.daily_time || "",
    start_time: Number(body.start_time || 0),
    enabled: body.enabled === false || body.enabled === 0 ? 0 : 1,
  };
  if (row.agent_id <= 0) throw fail(400, "agent_id is required");
  if (id) {
    const old = (await repo.listSchedules()).find((item) => Number(item.id) === Number(id));
    if (!old) throw fail(404, "排期不存在");
    if (Number(old.agent_id) !== row.agent_id) throw fail(403, "不能修改排期所属代理");
  }
  const template = await matches.prepare({ ...body.match, agent_id: row.agent_id });
  if (template.state !== undefined && Number(template.state) !== 0)
    throw fail(400, "schedule template cannot supply runtime state");
  row.payload = JSON.stringify(template);
  try {
    scheduleSlot({ ...row, id: Number(id) || 1 } as import("./schedule").MatchSchedule, now());
  } catch (error) {
    throw fail(400, (error as MatchLifecycleError).message as string);
  }
  return repo.saveSchedule(Number(id) || 0, row);
}

export async function tickTournaments(
  context: MatchTickContext,
  run = (row: MatchOrchestrationRow, work: "announce" | "tick") => tickTournament(row, context, work),
) {
  const { repo, runtime, scheduleSlot, now } = context;
  for (const schedule of await repo.listSchedules()) {
    if (!schedule.enabled) continue;
    try {
      let slot = scheduleSlot(schedule, now());
      const template = JSON.parse(schedule.payload) as Record<string, unknown>;
      // Expose the next signup; today's existing occurrence remains in the due scan.
      if (schedule.schedule_kind === "daily" && slot.startTime <= now())
        slot = scheduleSlot(schedule, now(), true);
      const row = await repo.ensureOccurrence(schedule, slot, {
        ...template,
        agent_id: schedule.agent_id,
        state: 1,
        start_time: slot.startTime,
        current_player: 0,
        current_live_player: 0,
        create_time: Math.floor(now() / 1000),
        update_time: Math.floor(now() / 1000),
      });
      if (row) await run(row, "announce");
    } catch (error) {
      runtime.log.error(
        "tournament schedule failed",
        schedule.id,
        (error as MatchLifecycleError).message,
      );
    }
  }
  for (const row of await runtime.store.listMatches()) {
    try {
      await run(row, "tick");
    } catch (error) {
      runtime.log.error("tournament tick failed", row.id, error);
    }
  }
}

export async function tickTournament(row: MatchOrchestrationRow, context: MatchTickContext, work: "announce" | "tick") {
  const { now, start, syncPause, poll, drain, awards, closeInvalidTables, withMatch, notify,
    flush, invalidate } = context;
  if (work === "announce") {
    await withMatch(row.id, (r, s) => {
      if (!s.announced) {
        s.announced = true;
        notify(r, s);
      }
    });
    return;
  }
  try {
    // Decide at the deadline before processing any still-pending payment.
    if (Number(row.state) === 1 && Number(row.start_time) <= now()) await start(row.id);
    else if (Number(row.state) === 2) {
      await syncPause(row.id);
      await poll(row.id);
      await drain(row.id);
    } else if (Number(row.state) === 3) {
      await drain(row.id);
      await awards(row.id);
    } else {
      await closeInvalidTables(row.id);
      await drain(row.id);
    }
    await withMatch(row.id, (r, s) => {
      if (!s.lastBroadcastAt || now() - s.lastBroadcastAt >= 30000) {
        s.lastBroadcastAt = now();
        notify(r, s);
      }
    });
    await flush(row.id);
  } catch (error) {
    if ((error as MatchLifecycleError).reason !== "MATCH_INTEGRITY_FAILURE") throw error;
    await invalidate(row.id, "GAME_INTEGRITY_FAILURE", error as MatchLifecycleError);
  }
}
