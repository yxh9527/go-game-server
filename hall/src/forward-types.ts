import type { ServiceConfig } from "../../shared/types.ts";
import type { HallPoolCredentials } from "./room-pool-types.ts";

export interface HallMatchParams extends HallPoolCredentials {
  championshipsConfigId?: unknown;
  type?: unknown;
}
export type HallMatchAction = "snapshot" | "register" | "unregister" | "reenter";
export interface HallMatchForwardRuntime {
  config?: Pick<ServiceConfig, "match_server">;
  env?: string;
  matchStore?: {
    replaceMetadata?(metadata: unknown): unknown;
    applyEnvelope(envelope: { event: "match_snapshot"; data: unknown }): unknown;
  };
}
/** JSON remains unknown; the existing loop and store own snapshot interpretation. */
export interface HallMatchForwardEnvelope {
  code?: unknown;
  msg?: unknown;
  metadata?: unknown;
  data?: unknown;
}
export interface HallFairParams extends HallPoolCredentials {
  gameRoomId?: unknown;
  currentInning?: unknown;
  roomType?: unknown;
}
export interface HallSmartParams extends HallPoolCredentials {
  roomType?: unknown;
  bizType?: unknown;
  bizParam?: unknown;
}
/** Only a property view of parsed JSON, before the original validation branches. */
export interface HallSmartBusiness extends Record<string, unknown> {
  roomType?: unknown;
  strategy?: unknown;
  reqType?: unknown;
  taskId?: unknown;
  operateType?: unknown;
  goodRoadType?: unknown;
}
export interface HallForwardError {
  code?: unknown;
  message?: unknown;
}
export interface HallForwardReply<T = unknown> {
  msgCode: unknown;
  errMsg: unknown;
  data: T | null;
}
export interface HallSmartMarket {
  overview: { participantCount: number; participantAmount: number };
  marketList: unknown[];
}
export interface HallSmartTasks {
  myTasks: unknown[];
}
export interface HallSmartFallbackReply {
  msgCode: number;
  errMsg: string | null;
  data: HallSmartMarket | HallSmartTasks | null;
}
