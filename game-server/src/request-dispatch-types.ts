import type { ControlSocket, ControlSocketState } from "./session-control-types.ts";

export interface RequestDispatchRuntime {
  env?: string;
  scratchTickets?: { authoritative?: unknown };
  cashRequestAdmission?: { pending: number };
  wallet: { authoritative?: unknown; run(work: () => unknown, runtime: object): unknown };
  bus?: { gameSessions?: unknown };
}
export interface RequestDispatchSessions {
  socketState(socket: ControlSocket): ControlSocketState;
  withSession<T>(socket: ControlSocket, work: () => T | PromiseLike<T>): Promise<T | false>;
  serialize<T>(socket: ControlSocket, work: () => T | PromiseLike<T>): T | PromiseLike<T>;
}
/** Framing and business parsing remain at the original codec/handler boundary. */
export interface RequestDispatchContext {
  runtime: RequestDispatchRuntime;
  sessions: RequestDispatchSessions;
  codec: Pick<typeof import("./codec.ts"), "MAX_FRAME_BYTES">;
  SEND: Pick<typeof import("./messages.ts").SEND, "PING" | "ROOM_PING" | "ROOM_LOGIN">;
  send(socket: ControlSocket, messageId: number, payload?: unknown): unknown;
  processMessage(socket: ControlSocket, data: unknown): unknown;
  closeSession(socket: ControlSocket): unknown;
}
