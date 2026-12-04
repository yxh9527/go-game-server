import type {
  GameRuntime,
  RoomConfig,
  ServiceConfig,
  GameKind,
  GameServerNode,
} from "../../shared/types.ts";
import type {
  ControlSession,
  ControlSocket,
  ControlCredentials,
  ControlIdentity,
} from "./session-control-types.ts";

/** Identity and credentials are interpreted only by the existing login checks. */
export interface RoomLoginRequest extends ControlCredentials, ControlIdentity {
  userId?: unknown;
  clubId?: unknown;
  roomId?: unknown;
  openHundredGame?: unknown;
}
export interface RoomLoginSession extends ControlSession {
  userId: number;
  name: string;
  clubId: number;
  roomId: number;
  wallet: number;
  agentId: number;
  topAgentId: number;
  accumulatedWin: number;
  inRoom: boolean;
  hasJoined: boolean;
  authenticated: boolean;
  openHundredGame: boolean;
  accumulatedWinByKind: { GGL1: number; GGL2: number };
  loginIdentity: string;
  loginId: string;
  socketId: string;
  currency: string;
  icon?: unknown;
}
export interface RoomLoginProfile {
  agentId?: unknown;
  clubId?: unknown;
  topAgentId?: unknown;
  userName?: unknown;
  icon?: unknown;
  userIcon?: unknown;
  currency?: unknown;
}
export interface RoomLoginRuntime {
  config?: ServiceConfig;
  configs?: RoomConfig[];
  gateway?: {
    validateToken?(token: unknown, userId: number): unknown | PromiseLike<unknown>;
    getLoginData?(
      userId: number,
    ): RoomLoginProfile | null | undefined | PromiseLike<RoomLoginProfile | null | undefined>;
  };
  wallet: { load(session: RoomLoginSession): unknown | PromiseLike<unknown> };
  registry: { getTable(roomId: number, agentId: number): { roomType?: number } | null };
  findConfig: typeof import("./registry.ts").findConfig;
  log: { error(...values: unknown[]): void; info?(...values: unknown[]): void };
}
export interface RoomLoginContext {
  runtime: GameRuntime;
  sessions: Pick<
    ReturnType<typeof import("./session-control.ts").createSessionControl>,
    "begin" | "identity" | "beginAttempt" | "accept"
  >;
  gameOf(roomType: number): { kind: GameKind } | null | undefined;
  hundredOwner(agentId: number): Promise<GameServerNode>;
  assertHundredAgentOwner: typeof import("../../shared/game-server-routing.ts").assertHundredAgentOwner;
  gameServerForRoom: typeof import("../../shared/game-server-routing.ts").gameServerForRoom;
  gameServerSlot: typeof import("../../shared/game-server-routing.ts").gameServerSlot;
  PUSH: Pick<typeof import("./messages.ts").PUSH, "ROOM_LOGIN">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
}
