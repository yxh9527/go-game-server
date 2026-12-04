import type { GameRuntime } from "../../types.ts";
import type {
  ControlSocket,
  ControlSession,
} from "../../../game-server/src/session-control-types.ts";
import type { SessionBackend, SessionFlag } from "./session-store-types.ts";
import type { SessionRedis } from "./bus-prod-types.ts";

export interface LegacySessionCoordinator {
  coordinationVersion?: string;
  memoryBackend?: SessionBackend;
  instanceId?: string;
  close?(): unknown;
  verify(session: ControlSession): SessionFlag | PromiseLike<SessionFlag>;
  serialize?(session: ControlSession, work: () => Promise<void>): unknown | PromiseLike<unknown>;
}
export interface SessionAdoptionRuntime {
  registry: {
    sessions: ReadonlyMap<ControlSocket, ControlSession>;
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): { roomType?: number } | null;
  };
}
export type SessionAdoptionNext = Pick<
  ReturnType<typeof import("../game-session-store.ts").createGameSessionStore>,
  "beginAttempt" | "claim" | "updateRoom"
>;
export interface SessionAdoptionExports {
  adoptGameSessions(
    runtime: GameRuntime,
    previous: LegacySessionCoordinator,
    next: SessionAdoptionNext,
  ): Promise<void>;
}
export interface SessionUpgradeRuntime {
  env?: string;
  bus?: { redis?: SessionRedis | null; gameSessions?: LegacySessionCoordinator };
}
export interface SessionUpgradeContext {
  runtime: GameRuntime;
  rel: typeof import("../../hot-import.ts").rel;
  metaUrl: string;
  v: string | number | undefined;
}
