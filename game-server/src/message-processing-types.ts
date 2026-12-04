import type { GameRuntime } from "../../shared/types";
import type { ControlSession, ControlSocket } from "./session-control-types";
import type { DepartureSession } from "./room-departure-types";
import type { HundredSubscriptionRequest } from "./core/hundred-subscription-types";
import type { PanelRemarkRequest, PanelGiftRequest } from "./core/player-panel-service-types";

export interface MessageSocket extends ControlSocket {
  send(frame: string | Buffer): unknown;
}
export interface MessageSession extends ControlSession, DepartureSession {
  roomClosing?: boolean;
}
export interface MessageRuntime {
  env?: string;
  registry: { session(socket: ControlSocket): MessageSession | null };
  log: { warn?(...values: unknown[]): void; info?(...values: unknown[]): void };
}
/** Property view used by existing business branches, without asserting JSON validation. */
export interface BusinessMessagePayload
  extends
    HundredSubscriptionRequest,
    PanelRemarkRequest,
    PanelGiftRequest,
    Record<string, unknown> {
  roomId?: unknown;
  gameRoomId?: unknown;
  currentInning?: unknown;
  faceValue?: unknown;
  uid?: unknown;
  openHundredGame?: unknown;
  changeRoom?: unknown;
  opType?: unknown;
  setType?: unknown;
}
export interface MessageProcessingContext {
  runtime: GameRuntime;
  sessions: Pick<
    ReturnType<typeof import("./session-control").createSessionControl>,
    "socketState" | "verify"
  >;
  codec: Pick<typeof import("./codec"), "decodeFrame">;
  SEND: Pick<
    typeof import("./messages").SEND,
    "PING" | "ROOM_PING" | "ROOM_LOGIN" | "SEND_JOIN_ROOM"
  >;
  PUSH: Pick<typeof import("./messages").PUSH, "PING" | "ROOM_PING">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  internalRoomPool: ReturnType<
    typeof import("./core/room-pool").createRoomQuery
  >["internalRoomPool"];
  tournament: Pick<
    Awaited<ReturnType<typeof import("./core/tournament").createTournamentControl>>,
    "handle"
  >;
  roomLogin: ReturnType<typeof import("./session-control").createRoomLogin>;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index").walletOf>, "refreshCarry">;
  finishPendingJoin(session: DepartureSession): Promise<unknown>;
  processGameMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}
