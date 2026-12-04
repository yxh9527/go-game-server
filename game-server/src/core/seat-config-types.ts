import type { GameKind } from "../../../shared/types.ts";
import type { SeatFundingTable } from "./seat-funding-types.ts";

export interface SeatGameSettings extends Readonly<Record<string, unknown>> {
  id: string;
  kind: GameKind;
  roomTypes: number[];
  confRoomType?: string | number;
  defaultCarryMin?: unknown;
  maxPeople?: number;
  minPeople?: number;
  startDelayMs?: number;
  incrementalSeatUpdates?: boolean;
  robotBehavior?: unknown;
  taxType?: number;
  taxPercent?: number;
}
/** Raw room settings retain game-specific fields until the existing parsers
 * interpret them. The shared carry minimum still uses Number(). */
export interface SeatRoomRow extends Readonly<Record<string, unknown>> {
  game_room_config_id?: number;
  room_type?: number;
  play_mode?: number;
  carry_min?: unknown;
}
export interface SeatCapacityPolicy {
  maxPeople?: number;
  gameStartNum?: number;
  randomSit?: unknown;
  taxType?: number;
  taxPercent?: number;
}
export interface SeatConfigTable extends SeatFundingTable {
  roomRules?: SeatCapacityPolicy;
}
export interface SeatBaseTable {
  gameId: string;
  kind: GameKind;
  roomId: number;
  roomType: number;
  cfg: SeatRoomRow;
  config: SeatGameSettings;
}
export interface SeatCreatedTable extends SeatConfigTable {
  gameId: string;
  kind: GameKind;
  roomId: number;
  roomType: number;
  cfg: SeatRoomRow;
  config: SeatGameSettings;
  createdAt: number;
  expiresAt: number;
  currentInning: number;
  roomState: number;
  phase: string;
  startAt: number;
  dealerPos: number;
  carryMin: number;
}
/** Named shared fields retain their types; other game additions stay unknown. */
export type SeatTableExtras = Partial<SeatCreatedTable> & Readonly<Record<string, unknown>>;
export interface SeatConfigGame {
  config: SeatGameSettings;
  extraTableFields(row: SeatRoomRow): SeatTableExtras;
  roomPolicy(table: SeatConfigTable): SeatCapacityPolicy;
  defaultBuyIn(table: SeatConfigTable): number;
}
