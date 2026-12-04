import type { ServiceConfig, GameServerNode, RedisCommands, RoomMember, Logger } from "./types.ts";
export interface DirectoryOptions {
  includeOffline?: boolean;
  includeDraining?: boolean;
}
export interface HandlerRoutingRuntime {
  config?: ServiceConfig;
  hundredAgentOwners?: Map<number, GameServerNode>;
  gameServerTopology?: string;
  gameServerNode?: Readonly<GameServerNode>;
  registry: {
    tables: ReadonlyMap<
      string,
      {
        kind?: "normal" | "hundred" | "slots";
        agentId?: number;
        roomType?: number;
        playMode?: number;
        cfg?: import("./types.ts").RoomConfig;
      }
    >;
  };
}
export interface StoredDirectoryNode extends GameServerNode {
  token: string;
}
export interface RoutingError {
  status?: unknown;
  name?: unknown;
  code?: unknown;
  message?: unknown;
  stack?: unknown;
  cause?: RoutingError;
}
export interface FaultFinance {
  roundId?: unknown;
  roundKey?: unknown;
  reservation?: { id?: unknown };
  reservationId?: unknown;
  phase?: unknown;
  status?: unknown;
  revision?: unknown;
  blocked?: unknown;
  lastOperation?: unknown;
}
export interface FaultRoom {
  agentId?: number;
  roomId?: number;
  gameId?: string;
  roomType?: number;
  phase?: string;
  currentInning?: number;
  createdAt?: unknown;
  expiresAt?: unknown;
  roundKey?: unknown;
  lotteryRound?: object;
  hand?: { id?: unknown; inning?: unknown; deadline?: unknown } | null;
  mtt?: { id?: unknown; fault?: { at: number; event: string; message: string } };
  members?: Pick<RoomMember, "uid" | "pos" | "point" | "bot" | "totalBet">[];
  observers?: { uid: number }[];
  roundFinance?: FaultFinance;
  finance?: FaultFinance;
  admissionTask?: unknown;
  roundAdmission?: unknown;
  partialCarryOut?: unknown;
  closureTask?: unknown;
}
export interface RoutingRuntime {
  config?: ServiceConfig;
  env?: string;
  bus?: { redis?: RedisCommands };
  rpc?: {
    bus?: { redis?: RedisCommands };
    common?: { [key: symbol]: { rounds?: ReadonlyMap<object, FaultFinance> } | undefined };
  };
  hundredAgentOwners?: ReadonlyMap<number, GameServerNode>;
  registry?: { tables?: ReadonlyMap<string, FaultRoom>; sessions?: ReadonlyMap<unknown, unknown> };
  log?: Logger;
}
export interface RoomRouteRequest {
  roomType?: unknown;
  room_type?: unknown;
  roomId?: unknown;
  room_id?: unknown;
  agentId?: unknown;
  gameId?: unknown;
}
export interface FaultOptions {
  event?: string;
  fatal?: boolean;
  table?: FaultRoom | null;
  session?: {
    agentId?: unknown;
    userId?: unknown;
    roomId?: unknown;
    currency?: unknown;
    loginRole?: unknown;
    token?: unknown;
    rawPayload?: unknown;
  } | null;
}
