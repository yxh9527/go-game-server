import type { GameServerNode, RedisCommands, ServiceConfig } from "../../shared/types.ts";

/** Existing JSON inputs. Numeric conversion and authentication remain at their original boundaries. */
export interface HallPoolCredentials {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
}
export interface HallPoolSelection {
  gameRoomConfigId?: unknown;
  roomType?: unknown;
  roomIndex?: unknown;
  reconnectRoomId?: unknown;
  gameServerId?: unknown;
  roomId?: unknown;
  gameRoomId?: unknown;
  agentId?: unknown;
  request?: { roomId?: unknown; roomType?: unknown; [field: string]: unknown } | null;
}
export interface HallPoolRuntime {
  config?: ServiceConfig;
  env?: string;
  roomAllocationCursor?: unknown;
  rpc?: { bus?: { redis?: Partial<RedisCommands> } };
  bus?: { redis?: Partial<RedisCommands> };
}
/** Game-server provider projections, not a validator for arbitrary JSON. */
export interface HallPoolRoom {
  roomId: number;
  roomType: number;
  roomIndex: number;
  gameRoomConfigId: number;
  playMode: number;
  totalPeople: number;
  maxPeople: number;
  gameServerId?: string;
  gameServerDomain?: string;
  hundredDomain?: string;
  carryUnresolved?: false;
  [field: string]: unknown;
}
export interface HallPoolUnresolvedCarry {
  carryUnresolved: true;
  roomId: number;
  roomType: 0;
  gameRoomConfigId?: never;
  gameServerId?: never;
}
export interface HallPoolHundredRoom {
  gameRoomConfigId: number;
  roomType: number;
  roomIndex: number;
  roomId: number;
  gameStatus: number;
  gameStatusStartTime: number;
  gameStatusDuration: number;
  serverNow: number;
  extendInfo: string;
  hundredDomain?: string;
  [field: string]: unknown;
}
export interface HallPoolResults {
  list: HallPoolRoom[];
  allocate: HallPoolRoom;
  "carry-room": HallPoolRoom | HallPoolUnresolvedCarry | null;
  "hundred-owner": GameServerNode & { agentId: number };
  "hundred-list": HallPoolHundredRoom[];
  wallet: { walletAmount: unknown };
  "smart-bet": unknown;
  "player-profile": unknown;
  "player-records": unknown;
  "user-center": unknown;
  "fair-code": unknown;
}
export type HallPoolAction = keyof HallPoolResults;
export interface HallPoolEnvelope {
  type?: unknown;
  instanceId?: unknown;
  code?: unknown;
  error?: unknown;
  data?: unknown;
}
