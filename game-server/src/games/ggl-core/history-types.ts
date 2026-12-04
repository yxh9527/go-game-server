import type { ScratchSettings } from "./entry-types.ts";
export interface ScratchHistoryAccount {
  agentId: number;
  userId: number;
  currency: string;
}
export interface ScratchHistoryQuery extends ScratchHistoryAccount {
  gameId: number;
  roomType: number;
  roomId: number;
  gameRoomId: number;
  size: number;
  startTime: number;
  endTime: number;
}
export interface ScratchHistoryStoredRow {
  userId?: unknown;
  agentId?: unknown;
  currency?: unknown;
  gameId?: unknown;
  log?: unknown;
}
export interface ScratchHistoryRawLog {
  roomType?: unknown;
  roomId?: unknown;
  gameRoomId?: unknown;
  serialNo?: unknown;
  faceValue?: unknown;
  huMask?: unknown;
  huCount?: unknown;
  multiplier?: unknown;
  amount?: unknown;
}
export interface ScratchHistoryWin {
  serialNo: string;
  faceValue: number;
  huMask: number[];
  huCount: number;
  multiplier: number;
  prizeTier: ReturnType<typeof import("./rules.ts").prizeFromMask>["prizeTier"];
  roomType: number;
  amount: number;
}
export interface ScratchHistoryResult {
  gameRoomId: number;
  winInfo: ScratchHistoryWin[];
}
export interface ScratchHistoryReads {
  pending: Map<string, Promise<ScratchHistoryResult>>;
}
export interface ScratchHistoryGateway {
  getScratchHistory?(query: ScratchHistoryQuery): Promise<{ records?: unknown }>;
}
export interface ScratchHistoryCache {
  getCache(key: string): Promise<unknown>;
  setCache(key: string, value: string, ttl: number): Promise<unknown>;
}
export interface ScratchHistoryRuntime {
  scratchHistoryReads?: ScratchHistoryReads;
  rpc?: { bus?: ScratchHistoryCache; gateway?: ScratchHistoryGateway };
  gateway?: ScratchHistoryGateway;
}
export interface ScratchHistoryTable {
  roomId: number;
  roomType: number;
  gameRoomId: number;
  agentId?: number;
  cfg?: { finance_game_id?: unknown };
  config: Pick<ScratchSettings, "denominations" | "winMultipliers">;
}
export interface ScratchHistoryContext {
  table: ScratchHistoryTable;
  session: { agentId?: number; userId?: number; currency?: string };
  runtime: ScratchHistoryRuntime;
  financialGameId?: unknown;
}
