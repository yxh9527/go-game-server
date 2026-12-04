import type { StorageMatchDocument } from "../../shared/rpc/types/storage-transport-types";
import type { createMemoryStore } from "../rpc/store";

export interface DevelopmentSchedule extends Record<string, unknown> {
  id: number;
}
export interface DevelopmentTournamentMemory {
  schedules: Map<number, DevelopmentSchedule>;
  occurrences: Map<string, number>;
  docs: Map<number, StorageMatchDocument["state"]>;
  queue: Promise<unknown>;
}
export interface DevelopmentTournamentRuntime {
  tournamentMemory?: DevelopmentTournamentMemory;
  store: Pick<ReturnType<typeof createMemoryStore>, "getMatch" | "insertMatch" | "updateMatch">;
}
