import type { GameKind, RoomState } from "../../shared/types.ts";
import type { WalletSession } from "./wallet/types.ts";
import type { ControlSocket } from "./session-control-types.ts";
import type { CatalogGame } from "./games/catalog-types.ts";
import type { GameContext } from "./core/game-types.ts";

export interface DepartureTable {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: GameKind;
}
export interface DepartureLedger {
  table: DepartureTable;
  detached: boolean;
  credited: boolean;
  persisted: boolean;
  cash: number;
}
export interface DepartureSession extends WalletSession {
  roomId?: number;
  gameId?: string;
  inRoom?: boolean;
  roomJoinTask?: PromiseLike<unknown>;
  leaveTask?: Promise<unknown>;
  roomLeave?: DepartureLedger;
}
export interface DepartureRuntime {
  leaveTaskStatus?: WeakMap<Promise<unknown>, { settled: boolean }>;
  registry: {
    session(socket: ControlSocket): DepartureSession | null;
    drop(socket: ControlSocket): unknown;
    getTable(roomId: number | undefined, agentId?: number, gameId?: string): DepartureTable | null;
  };
  wallet: {
    credit?(
      session: DepartureSession,
      amount: number,
      meta: { operation: DepartureLedger },
    ): unknown;
    persist(session: DepartureSession): unknown;
  };
  log?: { error?(...values: unknown[]): void };
}
export type DepartureGame = Pick<
  CatalogGame,
  "beforeLeave" | "afterRound" | "onLeave" | "canExitRoom"
>;
export interface RoomDepartureContext {
  runtime: DepartureRuntime;
  PUSH: Pick<typeof import("./messages.ts").PUSH, "USER_LEVEL_ROOM">;
  sessions: {
    updateRoom(session: DepartureSession, table: DepartureTable): unknown;
    release(session: DepartureSession): unknown;
  };
  gameOf(roomType: number): DepartureGame | null | undefined;
  ctxOf(
    socket: ControlSocket,
    session: DepartureSession,
    table: DepartureTable,
  ): GameContext<RoomState>;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  leaveHundred(socket: ControlSocket, session: DepartureSession): unknown;
  pushPoint(socket: ControlSocket, session: DepartureSession): unknown;
  persist(session: DepartureSession): unknown;
}
