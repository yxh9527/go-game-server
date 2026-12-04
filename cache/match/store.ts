import type { GameRuntime } from "../../shared/types.ts";
import type { StoreRowInput } from "../../shared/rpc/types/data-center-store-types.ts";
import type {
  StorageMatchDocument,
  StorageMatchWork,
} from "../../shared/rpc/types/storage-transport-types.ts";
import type { TournamentRepository } from "../../shared/rpc/types/tournament-store-types.ts";
import type { DevelopmentSchedule, DevelopmentTournamentRuntime } from "./store-types.ts";

const copy = <T>(value: T): T => structuredClone(value);
export function createDevTournamentStore(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as DevelopmentTournamentRuntime;
  const resident = (runtime.tournamentMemory ||= {
    schedules: new Map<number, DevelopmentSchedule>(),
    occurrences: new Map<string, number>(),
    docs: new Map<number, StorageMatchDocument["state"]>(),
    queue: Promise.resolve(),
  });
  const base = runtime.store;
  function locked<T>(work: () => T | PromiseLike<T>): Promise<T> {
    const task = resident.queue.catch(() => {}).then(work);
    resident.queue = task.catch(() => {});
    return task;
  }
  return {
    async readMatch(id: unknown) {
      return locked(async () => {
        const row = await base.getMatch(Number(id));
        return row
          ? { row, state: copy(resident.docs.get(Number(id)) || { registrations: {}, outbox: [] }) }
          : null;
      });
    },
    async listSchedules() {
      return [...resident.schedules.values()].map(copy);
    },
    async saveSchedule(id: unknown, row: StoreRowInput) {
      return locked(async () => {
        if (id && !resident.schedules.has(Number(id))) throw new Error("schedule not found");
        if (id && Number(resident.schedules.get(Number(id))!.agent_id) !== Number(row.agent_id))
          throw Object.assign(new Error("不能修改排期所属代理"), { status: 403 });
        id = Number(id) || Math.max(0, ...resident.schedules.keys()) + 1;
        const saved = { ...copy(row), id: id as number };
        resident.schedules.set(id as number, saved);
        return copy(saved);
      });
    },
    async ensureOccurrence(schedule: StoreRowInput, slot: StoreRowInput, row: StoreRowInput) {
      return locked(async () => {
        const current = resident.schedules.get(schedule.id as number);
        if (!current?.enabled) return null;
        if (
          ["agent_id", "payload", "schedule_kind", "timezone", "daily_time", "start_time"].some(
            (k) => String(current[k]) !== String(schedule[k]),
          )
        )
          return null;
        if (resident.occurrences.has(slot.key as string))
          return base.getMatch(resident.occurrences.get(slot.key as string));
        const saved = await base.insertMatch(row);
        resident.occurrences.set(slot.key as string, saved.id);
        return saved;
      });
    },
    async withMatch<T>(id: unknown, work: StorageMatchWork<T>) {
      return locked(async () => {
        const row = await base.getMatch(id);
        if (!row) return null;
        const state = copy(resident.docs.get(Number(id)) || { registrations: {}, outbox: [] });
        const result = await work({ row, state });
        await base.updateMatch(id, row);
        resident.docs.set(Number(id), state);
        return copy(result);
      });
    },
  } satisfies TournamentRepository;
}
