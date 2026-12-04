import type { GameRuntime } from "../../types.ts";
import type { StoreRowInput } from "./data-center-store-types.ts";
import type { StorageMatchDocument, StorageMatchWork } from "./storage-transport-types.ts";

/** The repository owns transaction/metadata containers. Full tournament state
 * is still interpreted by the existing match business modules. */
export interface TournamentRepository {
  readMatch(id: unknown): Promise<StorageMatchDocument | null>;
  listSchedules(): Promise<Record<string, unknown>[]>;
  saveSchedule(id: unknown, row: StoreRowInput): Promise<Record<string, unknown>>;
  ensureOccurrence(
    schedule: StoreRowInput,
    slot: StoreRowInput,
    row: StoreRowInput,
  ): Promise<Record<string, unknown> | null>;
  withMatch<T>(id: unknown, work: StorageMatchWork<T>): Promise<T | null>;
}
export interface DevelopmentTournamentExports {
  createDevTournamentStore(runtime: GameRuntime): TournamentRepository;
}
