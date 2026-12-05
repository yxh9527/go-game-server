import type { GameKind, RoomConfig, ServiceConfig } from "../../../shared/types";
import type { RoomLifecycle } from "./room-types";

export interface PoolTable extends RoomLifecycle {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
  cfg: RoomConfig;
  standby?: boolean;
}
export interface PoolTemplate {
  roomId: number;
  roomType: number;
  gameId?: string;
  agentId?: unknown;
  playMode?: number;
  cfg: RoomConfig;
}
export interface PoolGame {
  id: string;
  kind: GameKind;
  maxPeople?(table: RoomLifecycle): number;
  extraTableFields?(cfg: RoomConfig): { playMode?: unknown };
  createTable(roomId: number, roomType: number, cfg: RoomConfig): PoolTable;
}
export type PoolGameLookup = (roomType: number | undefined, table?: object) => PoolGame | null | undefined;
export interface PoolRange {
  start: number;
  end: number;
}
export interface PoolState {
  nextIndexes: Map<string, number>;
  partition: string | null;
  ranges?: Map<string, PoolRange>;
  reservations?: Map<string, Promise<void>>;
}
export interface PoolRegistry {
  tables: Map<string, PoolTable>;
  roomPoolState?: PoolState;
  getTable(roomId: unknown, agentId?: unknown, gameId?: string): PoolTable | null;
  setTable(roomId: number, table: PoolTable, agentId?: unknown, gameId?: string): unknown;
  listAgentGameRooms(agentId: unknown, gameId?: string): PoolTable[];
}
export interface PoolRedis {
  incrby?(key: string, amount: number): Promise<unknown>;
  eval?(script: string, keyCount: number, ...args: (string | number)[]): Promise<unknown>;
}
export interface PoolRuntime {
  registry: PoolRegistry;
  config?: Pick<
    ServiceConfig,
    | "game_server_directory"
    | "game_server_instance_slot"
    | "game_server_instance_count"
    | "game_server_legacy_index_count"
  >;
  bus?: { redis?: PoolRedis };
  rpc?: { bus?: { redis?: PoolRedis } };
  gameServerDraining?: unknown;
  log?: { error?(...values: unknown[]): void };
}
export interface PoolRoomSummary {
  roomId: number;
  roomType: number;
  gameRoomConfigId: number;
  roomIndex: number;
  playMode: number;
  totalPeople: number;
  maxPeople: number;
  gameId: string;
  createdAt?: number;
  expiresAt?: number;
  leftTime: number;
}
