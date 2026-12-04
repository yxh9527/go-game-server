import type { Request, Response, RequestHandler } from "express";
import type { ServiceConfig, Environment } from "../../shared/types.ts";
import type { HallMatchStore, HallMatchPlayerRow, HallMetadataRow } from "./store-types.ts";
import type { HallRoomSelectors, HallSelectionRow } from "./room-selection-types.ts";
import type { HallCenterParams } from "./user-center-types.ts";
import type { HallMatchParams, HallSmartParams } from "./forward-types.ts";
import type { HallPoolRuntime } from "./room-pool-types.ts";

export interface HallHttpParams
  extends HallRoomSelectors, HallCenterParams, HallMatchParams, HallSmartParams {
  _matchAgent?: unknown;
}
export interface HallHttpBody extends Record<string, unknown> {
  userId?: unknown;
  token?: unknown;
  userToken?: unknown;
  mttId?: unknown;
  roomId?: unknown;
  isOb?: unknown;
  request?: { roomId?: unknown; roomType?: unknown; [field: string]: unknown } | null;
}
export type HallHttpRequest = Request<
  Record<string, string>,
  unknown,
  HallHttpBody,
  Record<string, unknown>
>;
export type HallHttpResponse = Response<unknown>;
export type HallHttpHandler = RequestHandler<
  Record<string, string>,
  unknown,
  HallHttpBody,
  Record<string, unknown>
>;
export type HallHttpWork = (request: HallHttpRequest, response: HallHttpResponse) => unknown;
export interface HallHttpError {
  code?: unknown;
  status?: unknown;
  message?: unknown;
}
export interface HallHttpProfile {
  agentId?: unknown;
  clubId?: unknown;
  userName?: unknown;
  currency?: string | { symbol?: string };
}
export interface HallHttpGateway {
  authenticate?(
    token: unknown,
    userId: number,
  ): Promise<{ success: boolean; userId?: number; message?: unknown }>;
  getLoginData?(userId: number): Promise<HallHttpProfile>;
}
export interface HallHttpConfig extends ServiceConfig {
  room_population?: Record<string, unknown>;
}
export interface HallHttpRuntime {
  env?: Environment;
  hotVersion?: string | number;
  config: HallHttpConfig;
  matchStore: HallMatchStore;
  roomStore: { list(): HallSelectionRow[] };
  log: { error(...values: unknown[]): void };
  gateway?: HallHttpGateway;
  bus?: HallPoolRuntime["bus"];
  rpc: {
    bus?: NonNullable<HallPoolRuntime["rpc"]>["bus"];
    gateway?: HallHttpGateway;
    common: {
      getBalance(userId: number): Promise<unknown>;
      tournamentTickets?(account: {
        userId: number;
        agentId: number;
        currency: string;
      }): Promise<unknown>;
    };
    lobby: {
      listMatchPlayers?(): Promise<HallMatchPlayerRow[]>;
      listAwards?(): Promise<HallMetadataRow[]>;
      listBlinds?(): Promise<HallMetadataRow[]>;
      listFinanceGames?(): Promise<unknown>;
      countUnusedTickets(userId: number): Promise<unknown>;
    };
  };
}
/** Development files are absent from production. These contracts are checked by tests. */
export interface HallDevelopmentConfigs {
  refreshRoomConfigs(runtime: import("../../shared/types.ts").GameRuntime): Promise<void>;
}
export interface HallDevelopmentRecordData extends Record<string, unknown> {
  exploitsInfoMsgs: unknown[];
}
export interface HallDevelopmentRecords {
  getDevHoldemRecordDetail(
    runtime: Pick<HallHttpRuntime, "config">,
    roomId: number,
    inning: number,
    params: HallHttpParams,
  ): Promise<HallDevelopmentRecordData | null>;
}
