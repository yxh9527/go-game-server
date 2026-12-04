import type { GameRuntime, RoomState } from "../../../shared/types.ts";
import type { RoomLifecycle } from "./room-types.ts";
import type { DepartureSession, DepartureGame, DepartureTable } from "../room-departure-types.ts";
import type { ControlSocket } from "../session-control-types.ts";
import type { CatalogGame } from "../games/catalog-types.ts";
import type { TableIO } from "./game-types.ts";

export interface TickTable extends RoomLifecycle, DepartureTable {
  roomId: number;
  roomType: number;
  gameId: string;
  kind: DepartureTable["kind"];
  mtt?: { fault?: unknown };
  smartTasks?: ReadonlyMap<unknown, unknown>;
  fairPersistence?: { pending: ReadonlyMap<unknown, unknown> };
}
export type TickSession = DepartureSession;
export type TickResult = Promise<PromiseSettledResult<unknown>[]>;
export type TickGame = DepartureGame & Pick<CatalogGame, "tick">;
export interface TickRuntime {
  env?: string;
  gameServerDraining?: unknown;
  sessionRenewTask?: Promise<unknown>;
  cashTickTask?: TickResult;
  bus?: { gameSessions?: unknown };
  userCenterState?: { outgoing: { size: number } };
  registry: {
    sessions: Map<ControlSocket, TickSession>;
    tables: Map<string, TickTable>;
    getTable(roomId: number, agentId?: number, gameId?: string): TickTable | null;
    removeTable(roomId: number, agentId?: number, gameId?: string): unknown;
    drop(socket: ControlSocket): unknown;
  };
  wallet: {
    authoritative?: boolean;
    managed(): boolean;
    run<T>(action: () => T, runtime: GameRuntime): Promise<Awaited<T>>;
  };
  log: { error(...values: unknown[]): void };
}
export interface RoomTickContext {
  runtime: GameRuntime;
  tournament: Pick<
    Awaited<ReturnType<typeof import("./tournament.ts").createTournamentControl>>,
    "tick"
  >;
  userCenter: Pick<ReturnType<typeof import("./user-center.ts").installUserCenter>, "flush">;
  smartBet: Pick<ReturnType<typeof import("./smart-bet.ts").createSmartBet>, "flush" | "tick">;
  sessions: Pick<
    ReturnType<typeof import("../session-control.ts").createSessionControl>,
    "renewAll"
  >;
  leaveTaskStatus: WeakMap<Promise<unknown>, { settled: boolean }>;
  finishPendingLeave(session: TickSession): Promise<unknown>;
  leaveTable(
    socket: ControlSocket,
    session: TickSession,
    table: DepartureTable,
    game: DepartureGame | null | undefined,
  ): Promise<unknown>;
  gameOf(roomType: number): TickGame | null | undefined;
  tableIo(table: RoomState): TableIO;
  lifecycle: Pick<typeof import("./room-lifecycle.ts"), "isExpired">;
  fair: Pick<typeof import("./fair-code.ts"), "flushFairProof">;
  cashWallet: Pick<ReturnType<typeof import("../wallet/index.ts").walletOf>, "guardCashTable">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./player-panel.ts").createPlayerPanel>>,
    "syncRoomBots"
  >;
  expireRoom(table: RoomState): Promise<unknown>;
  pool: Pick<ReturnType<typeof import("./room-pool.ts").createRoomPool>, "expand">;
  logGameServerFault: typeof import("../../../shared/game-server-routing.ts").logGameServerFault;
}
