import type { GameDefinition, RoomConfig } from "../../../shared/types.ts";
export interface SlotsSettings extends GameDefinition {
  defaultRoomIndex?: number;
}
export interface SlotsTable {
  gameId: string;
  kind: "slots";
  roomId: number;
  roomType: number;
  cfg: RoomConfig;
  config: SlotsSettings;
  gameRoomId: number;
  roomIndex: number;
  history?: unknown[];
}
