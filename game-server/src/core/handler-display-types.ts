import type { IncomingMessage, ServerResponse } from "node:http";
import type { GameRuntime, RoomState } from "../../../shared/types.ts";
import type { MessageSession, MessageSocket } from "../message-processing-types.ts";
import type { FairTable } from "./fair-types.ts";

export interface HandlerDisplaySession extends MessageSession {}
export interface HandlerDisplayTable extends FairTable {
  closing?: boolean;
}
export interface HandlerDisplayRequest {
  gameRoomId?: unknown;
  roomType?: unknown;
  currentInning?: unknown;
}
export interface HandlerDisplayRuntime {
  env?: string;
  registry: {
    getTable(roomId: number, agentId: number, gameId: string): RoomState | null;
    listByRoomType(roomType: number): RoomState[];
    listAgentGameRooms(agentId: number | undefined): HandlerDisplayTable[];
  };
}
export type DevelopmentRecordResult =
  | ReturnType<typeof import("../games/holdem/engine.ts").texasHistoryDetail>
  | ReturnType<typeof import("../games/zjh/engine.ts").historyDetail>
  | ReturnType<typeof import("../games/sgay/engine.ts").historyDetail>
  | ReturnType<typeof import("../games/mahjong/engine.ts").historyDetail>;
export type DevelopmentRecordReader = (
  roomId: number,
  inningNum: number,
  userId?: number,
  agentId?: number,
) => DevelopmentRecordResult;
export interface DevelopmentHttpRuntime {
  gateway?: {
    validateToken?(token: string, userId: number): unknown | PromiseLike<unknown>;
    getLoginData(
      userId: number,
    ):
      | { agentId?: unknown }
      | null
      | undefined
      | PromiseLike<{ agentId?: unknown } | null | undefined>;
  };
  getDevHoldemRecordDetail?: DevelopmentRecordReader;
}
export interface DevelopmentHttpExports {
  handleLocalRequest(runtime: GameRuntime, req: IncomingMessage, res: ServerResponse): boolean;
}
export interface HandlerDisplayContext {
  runtime: GameRuntime;
  SEND: Pick<
    typeof import("../messages.ts").SEND,
    "SEND_BLOCKCHAIN_VERIFY" | "SEND_BLOCKCHAIN_INFO"
  >;
  PUSH: Pick<
    typeof import("../messages.ts").PUSH,
    "DZPK_RESULT_BLOCKCHAIN_VERIFY" | "DZPK_RESULT_BLOCKCHAIN_INFO"
  >;
  fair: Pick<typeof import("./fair-code.ts"), "fairCodeList" | "fairCodeDetail">;
  roomEntry: Pick<
    ReturnType<typeof import("../session-control.ts").createRoomEntry>,
    "processRoomMessage"
  >;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  holdemEngine: Pick<typeof import("../games/holdem/engine.ts"), "texasHistoryDetail">;
  zjhEngine: Pick<typeof import("../games/zjh/engine.ts"), "historyDetail">;
  sgayEngine: Pick<typeof import("../games/sgay/engine.ts"), "historyDetail">;
  mahjongEngine: Pick<typeof import("../games/mahjong/engine.ts"), "historyDetail">;
  localHttp: DevelopmentHttpExports | null;
}
