import type { FSWatcher } from "node:fs";
import type { HistoryRuntime } from "../../shared/history-types.ts";
import type { UserCenterQuery, UserCenterResult } from "../../shared/user-center-types.ts";

export interface HallCenterParams {
  userId?: unknown;
  uid?: unknown;
  token?: unknown;
  userToken?: unknown;
  pageNum?: unknown;
  pageSize?: unknown;
  startTime?: unknown;
  endTime?: unknown;
  startDateDiff?: unknown;
  endDateDiff?: unknown;
  gameRoomId?: unknown;
  id?: unknown;
  currInning?: unknown;
  inningNum?: unknown;
  sortRule?: unknown;
  roomType?: unknown;
  privateRoom?: unknown;
}
export type HallCenterFilter = Omit<UserCenterQuery, "userId" | "agentId" | "currency"> & {
  privateRoom: boolean;
};
export interface HallCenterProfile {
  userId?: unknown;
  agentId?: unknown;
  clubId?: unknown;
  currency?: { symbol?: string };
  userName?: unknown;
  name?: unknown;
  imageUrl?: unknown;
  userIcon?: unknown;
  avatar?: unknown;
  icon?: unknown;
}
export interface HallCenterGateway {
  authenticate?(token: unknown, userId: number): Promise<{ success?: unknown; userId?: unknown }>;
  getLoginData(userId: number): Promise<HallCenterProfile | null | undefined>;
}
export interface ProjectionLogger {
  error(...values: unknown[]): void;
}
export interface ProjectionWatchState {
  watchFormat?: number;
  watcher?: FSWatcher | null;
  change?: number;
  dirty: boolean;
}
export interface UserCenterProjectionState extends ProjectionWatchState {
  version: string;
  project: typeof import("../../shared/user-center.ts").projectUserCenter;
  generation?: number;
  reloadSerial?: number;
  loading: Promise<void> | null;
}
export interface HallCenterRuntime extends HistoryRuntime {
  env?: string;
  config?: { match_server?: string };
  log?: ProjectionLogger;
  userCenterProjection?: UserCenterProjectionState;
}
export interface HallProjectionLoader {
  importHotModule(
    location: string,
    version: string,
  ): Promise<typeof import("../../shared/user-center.ts")>;
}
export interface HallCenterError {
  status?: number;
  code?: number | string;
  message?: string;
}
export interface TournamentHistoryResponse {
  code?: number;
  msg?: string;
  data?: unknown;
}
export interface HallCenterResponse<T> {
  msgCode: number | string;
  errMsg: string | null | undefined;
  data: T | null;
}
export type HallCenterHistoryResponse = HallCenterResponse<UserCenterResult>;
export type HallCenterProfileResponse = HallCenterResponse<{
  playerId: number;
  name: string;
  imageUrl: string;
  clubId: number;
}>;
