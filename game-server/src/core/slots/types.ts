import type { GameDefinition, RoomConfig } from "../../../../shared/types";
export interface SlotsSettings extends GameDefinition {
  kind: "slots";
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
