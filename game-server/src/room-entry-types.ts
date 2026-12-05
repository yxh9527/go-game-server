import type { GameRuntime, RoomState } from "../../shared/types";
import type { MessageSession, MessageSocket } from "./message-processing-types";
import type { DepartureTable, DepartureGame, DepartureSession } from "./room-departure-types";
import type { CatalogGame } from "./games/catalog-types";
import type { GameContext } from "./core/game-types";

export interface RoomEntrySession extends MessageSession {
  roomHydrating?: boolean;
  openHundredGame?: unknown;
  hasJoined?: boolean;
}
export interface RoomEntryTable extends DepartureTable {
  agentId?: number;
  playMode?: number;
  phase?: string;
  standby?: boolean;
}
export interface RoomEntryPayload {
  roomId?: unknown;
  roomType?: unknown;
  openHundredGame?: unknown;
  changeRoom?: unknown;
}
export type RoomEntryGame = DepartureGame & Pick<CatalogGame, "kind" | "onJoin" | "onLoginRoom">;
export interface RoomEntryRuntime {
  registry: {
    getTable(roomId: number | undefined, agentId?: number, gameId?: string): RoomEntryTable | null;
  };
}
export interface RoomEntryContext {
  runtime: GameRuntime;
  SEND: Pick<
    typeof import("./messages").SEND,
    "LOGIN_ROOM" | "SEND_JOIN_ROOM" | "SEND_LEVEL_OUT"
  >;
  PUSH: Pick<
    typeof import("./messages").PUSH,
    "ROOM_DISSMISS" | "DZPK_PUSH_BLOCKCHAIN_NOTIFY" | "USER_LOGIN_KICKOUT"
  >;
  sessions: Pick<
    ReturnType<typeof import("./session-control").createSessionControl>,
    "promote" | "updateRoom"
  >;
  gameOf(roomType: number, table?: object): RoomEntryGame | null | undefined;
  ctxOf(
    socket: MessageSocket,
    session: RoomEntrySession,
    table: RoomEntryTable,
    body?: unknown,
  ): GameContext<RoomState>;
  lifecycle: Pick<typeof import("./core/room-lifecycle"), "isExpired">;
  fair: Pick<typeof import("./core/fair-code"), "currentFairCode">;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index").walletOf>, "checkCashEntry">;
  playerPanel: Pick<
    Awaited<ReturnType<typeof import("./core/player-panel").createPlayerPanel>>,
    "syncRoomBots"
  >;
  pool: Pick<ReturnType<typeof import("./core/room-pool").createRoomPool>, "expand">;
  ensureTable(roomId: number, roomType: number, agentId?: number): RoomState | null;
  expireRoom(table: RoomState): Promise<unknown>;
  finishPendingJoin(session: DepartureSession): Promise<unknown>;
  finishPendingLeave(session: DepartureSession): Promise<unknown>;
  rejectSeatedExit(
    socket: MessageSocket,
    session: RoomEntrySession,
    table: RoomEntryTable,
    game: DepartureGame | null | undefined,
  ): unknown;
  leaveTable(
    socket: MessageSocket,
    session: RoomEntrySession,
    table: DepartureTable,
    game: DepartureGame | null | undefined,
  ): Promise<unknown>;
  sendLeaveResult(socket: MessageSocket, session: RoomEntrySession): unknown;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  pushPoint(socket: MessageSocket, session: RoomEntrySession): unknown;
  persist(session: RoomEntrySession): Promise<unknown>;
  processTableMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}
