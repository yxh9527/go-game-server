import type { LeaseSession } from "../../shared/rpc/types/session-store-types.ts";
import type { RevocationListenerState } from "../../shared/session-revocation-types.ts";

export interface ControlSocket {
  readyState: number;
  close?(code?: number, reason?: string): unknown;
}
export interface ControlSession extends LeaseSession {
  authenticated?: boolean;
  superseded?: boolean;
  loginRole?: "primary" | "hundred";
  sessionGeneration?: number;
  loginIdentity?: string;
  loginAttempt?: number;
  loginGroup?: string | number;
}
export interface ControlSocketState {
  closed?: boolean;
  loginTask?: Promise<unknown>;
  closeTask?: Promise<unknown>;
  pendingMessages?: number;
  actions?: Set<Promise<unknown>>;
}
export type ControlCoordinator = Pick<
  ReturnType<typeof import("../../shared/rpc/game-session-store.ts").createGameSessionStore>,
  | "instanceId"
  | "subscribe"
  | "beginAttempt"
  | "claim"
  | "release"
  | "verify"
  | "withSession"
  | "serialize"
  | "renew"
  | "updateRoom"
>;
export interface SessionControlState extends RevocationListenerState {
  sequence: number;
  latest: Map<string, number>;
  queues: Map<string, Promise<unknown>>;
  sockets: WeakMap<ControlSocket, ControlSocketState>;
  pendingLogins?: Map<number, number>;
  latestKeysByUser?: Map<number, Set<string>>;
  instanceId?: string;
}
export interface ControlRuntime {
  sessionControl?: SessionControlState;
  bus?: { gameSessions?: ControlCoordinator };
  registry: {
    sessions: Map<ControlSocket, ControlSession>;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): { roomType?: unknown } | null;
    bind(socket: ControlSocket, session: ControlSession): unknown;
    session(socket: ControlSocket): ControlSession | null;
  };
  wallet?: { deliver(work: () => unknown): unknown };
  log?: { info?(...values: unknown[]): void; error?(...values: unknown[]): void };
}
export interface ControlHooks {
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  close(socket: ControlSocket): unknown;
  kickId: number;
}
export interface ControlCredentials {
  auxiliaryOnly?: unknown;
  [field: string]: unknown;
}
export interface ControlIdentity {
  userToken?: unknown;
  token?: unknown;
  deviceId?: unknown;
}
export type ControlEntry = [ControlSocket, ControlSession];
