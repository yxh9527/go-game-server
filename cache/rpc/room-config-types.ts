import type { FSWatcher } from "node:fs";
import type { RoomConfig } from "../../shared/types.ts";

export interface DevelopmentRoomConfigRuntime {
  rpc?: { lobby?: { store?: { listRooms(): Promise<RoomConfig[]> } } };
  roomStore?: { replace(rows: RoomConfig[]): unknown };
  configs?: RoomConfig[];
  devRoomConfigWatcher?: FSWatcher;
  log?: { error?(message: string, error: unknown): void };
}
