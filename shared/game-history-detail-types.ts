import type { NativeHistoryPlayer } from "./native-history-types.ts";
export interface GameHistoryAccount {
  userId?: unknown;
  agentId?: unknown;
  currency?: string;
  [field: string]: unknown;
}
export interface GameHistoryRequest {
  roomId?: unknown;
  gameRoomId?: unknown;
  inningNum?: unknown;
  roomType?: unknown;
  [field: string]: unknown;
}
export interface HistoryDetailIdentity {
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  roomId?: unknown;
  inning?: unknown;
  roomType?: unknown;
  detail?: { nativeHistory?: { row?: unknown }; [field: string]: unknown };
}
export interface NativeHistoryDetail {
  exploitsInfoMsgs: {
    gameInningId: string;
    gameRoomUnion: { gameRoomId: unknown; roomConfig: string };
    inningResults: string;
    inningInfo: string;
    roundList: string;
    memberResults: {
      uid?: number;
      pos?: number;
      userInfo?: NativeHistoryPlayer["userInfo"];
      openingPoint?: number;
      point?: number;
      score?: number;
    }[];
  }[];
}
