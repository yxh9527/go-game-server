import type { ServiceConfig, RoomConfig, GameRuntime } from "../../../shared/types";
import type { PoolTable, PoolGameLookup } from "./room-pool-types";
import type { HundredSubscriptionSession } from "./hundred-subscription-types";
import type { FinanceRouteIndex } from "../../../shared/rpc/game-routes";

export interface RoomAccessRequest {
  roomType?: unknown;
  roomId?: unknown;
  playMode?: unknown;
}
export type RoomAccessSession = Pick<
  HundredSubscriptionSession,
  "agentId" | "hundredRoomId" | "hundredGameId"
>;
export interface RoomAccessRuntime {
  env?: string;
  config?: ServiceConfig;
  configs: RoomConfig[];
  findConfig(
    configs: RoomConfig[],
    roomId: number,
    roomType: number | undefined,
  ): RoomConfig | null;
  registry: {
    tables: ReadonlyMap<string, PoolTable>;
    getTable(roomId: number | undefined, agentId?: number, gameId?: string): PoolTable | null;
    setTable(roomId: number, table: PoolTable, agentId?: number, gameId?: string): unknown;
  };
}
export interface RoomAccessContext {
  runtime: GameRuntime;
  gameOf: PoolGameLookup;
  pool: Pick<ReturnType<typeof import("./room-pool").createRoomPool>, "track" | "wasAllocated">;
  financeRoutes: FinanceRouteIndex | null | undefined;
  gameServerForRoom: typeof import("../../../shared/game-server-routing").gameServerForRoom;
  gameServerSlot: typeof import("../../../shared/game-server-routing").gameServerSlot;
  assertHundredAgentOwner: typeof import("../../../shared/game-server-routing").assertHundredAgentOwner;
  canonicalHundredRoom: typeof import("../../../shared/game-server-routing").canonicalHundredRoom;
  canonicalHundredRows: typeof import("../../../shared/game-server-routing").canonicalHundredRows;
  resolveRoomGameRoute: typeof import("../../../shared/rpc/game-routes").resolveRoomGameRoute;
}
