import type { IncomingMessage, ServerResponse } from "node:http";
import type { GameRuntime, RoomState } from "../../../../shared/types";
import type { MessageSession, MessageSocket } from "../../types";
import type { FairTable } from "../fair/types";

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
    tables: ReadonlyMap<unknown, RoomState>;
    listAgentGameRooms(agentId: number | undefined): HandlerDisplayTable[];
  };
}
export type DevelopmentRecordResult = {
  exploitsInfoMsgs: readonly {
    gameInningId: string;
    gameRoomUnion: { gameRoomId: number; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    memberResults: readonly { uid: number; pos: number; score: number; point: number }[];
  }[];
} | null;
export interface DevelopmentHistoryProvider {
  priority: number;
  unscoped?: boolean;
  accepts?(table: RoomState): boolean;
  read(table: RoomState, inningNum: number, userId?: number): DevelopmentRecordResult;
}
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
    typeof import("../../messages").SEND,
    "SEND_BLOCKCHAIN_VERIFY" | "SEND_BLOCKCHAIN_INFO"
  >;
  PUSH: Pick<
    typeof import("../../messages").PUSH,
    "DZPK_RESULT_BLOCKCHAIN_VERIFY" | "DZPK_RESULT_BLOCKCHAIN_INFO"
  >;
  fair: Pick<typeof import("../fair/fair-code"), "fairCodeList" | "fairCodeDetail">;
  roomEntry: Pick<
    ReturnType<typeof import("../../session-control").createRoomEntry>,
    "processRoomMessage"
  >;
  send(socket: MessageSocket, messageId: number, payload?: unknown): unknown;
  localHttp: DevelopmentHttpExports | null;
}
