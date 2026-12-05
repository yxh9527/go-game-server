import type { GameRuntime, RoomState } from "../../shared/types";
import type { MessageSession, MessageSocket } from "./message-processing-types";
import type { RoomEntryTable } from "./room-entry-types";
import type { DepartureGame } from "./room-departure-types";
import type { CatalogGame } from "./games/catalog-types";
import type { GameContext, TableIO } from "./core/game-types";
import type { FairPersistence } from "./core/fair-types";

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
  SEND: typeof import("./messages").SEND;
  PUSH: typeof import("./messages").PUSH;
  gameOf(roomType: number, table?: object): TableMessageGame | null | undefined;
  ctxOf(
    socket: MessageSocket,
    session: TableMessageSession,
    table: RoomState,
    body?: unknown,
  ): GameContext<RoomState>;
  tableIo(table: RoomState): TableIO;
  lifecycle: Pick<typeof import("./core/room-lifecycle"), "isExpired">;
  fair: Pick<typeof import("./core/fair-code"), "flushFairProof">;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index").walletOf>, "guardCashTable">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./core/player-panel").createPlayerPanel>>,
    "profile" | "quota" | "remark" | "gift"
  >;
  seatView: Pick<typeof import("./core/seat-view"), "restoreSeatRequest">;
  pool: Pick<ReturnType<typeof import("./core/room-pool").createRoomPool>, "expand">;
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
