import type { Request, Response } from "express";
import type { ServiceConfig } from "../../shared/types.ts";

export interface HallWebRuntime {
  config: ServiceConfig;
}
/** Host header is stringified only at the existing address helper. */
export interface HallWebHostRequest {
  headers: { host?: unknown };
}
/** Query values retain Express parsing until the original URLSearchParams call. */
export type HallWebRequest = Request<
  Record<string, string>,
  unknown,
  unknown,
  Record<string, unknown>
>;
export type HallWebResponse = Response<unknown>;
/** Dev-only module is omitted from production source/typecheck contexts. */
export interface HallWebDevelopmentPatch {
  HALL_DEV_PATCH: string;
}
