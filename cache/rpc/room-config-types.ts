import type { SourceWatcher } from "../../shared/hot-watch-types.ts";
import type { RoomConfig } from "../../shared/types.ts";

export interface DevelopmentRoomConfigRuntime {
  rpc?: { lobby?: { store?: { listRooms(): Promise<RoomConfig[]> } } };
  roomStore?: { replace(rows: RoomConfig[]): unknown };
  configs?: RoomConfig[];
  devRoomConfigWatcher?: SourceWatcher;
  log?: { error?(message: string, error: unknown): void };
}
