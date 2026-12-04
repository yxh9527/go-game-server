import type { GameRuntime } from "../../shared/types.ts";
import type { ControlSession, ControlSocket } from "./session-control-types.ts";
import type { DepartureSession } from "./room-departure-types.ts";
import type { HundredSubscriptionRequest } from "./core/hundred-subscription-types.ts";
import type { PanelRemarkRequest, PanelGiftRequest } from "./core/player-panel-service-types.ts";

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
    ReturnType<typeof import("./session-control.ts").createSessionControl>,
    "socketState" | "verify"
  >;
  codec: Pick<typeof import("./codec.ts"), "decodeFrame">;
  SEND: Pick<
    typeof import("./messages.ts").SEND,
    "PING" | "ROOM_PING" | "ROOM_LOGIN" | "SEND_JOIN_ROOM"
  >;
  PUSH: Pick<typeof import("./messages.ts").PUSH, "PING" | "ROOM_PING">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  internalRoomPool: ReturnType<
    typeof import("./core/room-pool.ts").createRoomQuery
  >["internalRoomPool"];
  tournament: Pick<
    Awaited<ReturnType<typeof import("./core/tournament.ts").createTournamentControl>>,
    "handle"
  >;
  roomLogin: ReturnType<typeof import("./session-control.ts").createRoomLogin>;
  cashWallet: Pick<ReturnType<typeof import("./wallet/index.ts").walletOf>, "refreshCarry">;
  finishPendingJoin(session: DepartureSession): Promise<unknown>;
  processGameMessage(
    socket: MessageSocket,
    messageId: number,
    payload: unknown,
    session: MessageSession,
    currentSession: () => boolean,
  ): unknown;
}
