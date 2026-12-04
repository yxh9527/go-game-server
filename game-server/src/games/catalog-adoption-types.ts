import type { GameRuntime, GameKind, GameDefinition, RoomConfig } from "../../../shared/types.ts";
import type { SeatCapacityPolicy } from "../core/seat-config-types.ts";
import type { CatalogEntry } from "./catalog-types.ts";

export interface CatalogAdoptionTable {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
  cfg?: RoomConfig;
  config?: GameDefinition;
  roomRules?: SeatCapacityPolicy;
  playMode?: number;
}
export interface CatalogAdoptionRuntime {
  registry: { tables: ReadonlyMap<string, CatalogAdoptionTable> };
}
export interface CatalogAdoptionContext {
  runtime: GameRuntime;
  gameOf(roomType: unknown): CatalogEntry | null;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("../core/player-panel.ts").createPlayerPanel>>,
    "syncRoomBots"
  >;
  features: Pick<typeof import("../core/room-features.ts"), "initializeRoomStats" | "syncMembers">;
}
