import type { GameRuntime, RoomState } from "../../shared/types.ts";
import type { MessageSession, MessageSocket } from "./message-processing-types.ts";
import type { RoomEntryTable } from "./room-entry-types.ts";
import type { DepartureGame } from "./room-departure-types.ts";
import type { CatalogGame } from "./games/catalog-types.ts";
import type { GameContext, TableIO } from "./core/game-types.ts";
import type { FairPersistence } from "./core/fair-types.ts";

export interface TableMessageTable extends RoomEntryTable {
  members?: { uid?: number }[];
  mtt?: { fault?: unknown };
  fairPersistence?: FairPersistence;
}
export interface TableMessageSession extends MessageSession {
  roomHydrating?: boolean;
}
export interface TableMessageError {
  status?: unknown;
  message?: unknown;
}
export type TableMessageGame = DepartureGame &
  Pick<CatalogGame, "kind" | "onMessage" | "onLoginRoom">;
export interface TableMessageRuntime {
  env?: string;
  registry: {
    getTable(
      roomId: number | undefined,
      agentId?: number,
      gameId?: string,
    ): TableMessageTable | null;
  };
}
export interface TableMessageContext {
  runtime: GameRuntime;
  SEND: typeof import("./messages.ts").SEND;
  PUSH: typeof import("./messages.ts").PUSH;
  gameOf(roomType: number): TableMessageGame | null | undefined;
  ctxOf(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    body?: unknown,
  ): GameContext<RoomState>;
  tableIo(table: RoomState): TableIO;
  lifecycle: Pick<typeof import("./core/room-lifecycle.ts"), "isExpired">;
  fair: Pick<typeof import("./core/fair-code.ts"), "flushFairProof">;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index.ts").walletOf>, "guardCashTable">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./core/player-panel.ts").createPlayerPanel>>,
    "profile" | "quota" | "remark" | "gift"
  >;
  seatView: Pick<typeof import("./core/seat-view.ts"), "restoreSeatRequest">;
  pool: Pick<ReturnType<typeof import("./core/room-pool.ts").createRoomPool>, "expand">;
  expireRoom(table: RoomState): Promise<unknown>;
  rejectSeatedExit(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    game: DepartureGame | null | undefined,
  ): unknown;
  leaveTable(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    game: DepartureGame | null | undefined,
  ): Promise<unknown>;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  pushPoint(socket: MessageSocket, session: TableMessageSession): unknown;
  sendWalletPoint(socket: MessageSocket, session: TableMessageSession): unknown;
  persist(session: TableMessageSession): Promise<unknown>;
}
