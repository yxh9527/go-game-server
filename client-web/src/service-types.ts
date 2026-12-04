import type { Application } from "express";
import type { ServiceConfig } from "../../shared/types.ts";

export interface ClientServiceConfig extends ServiceConfig {
  client_web_workers?: unknown;
  client_web_port?: number;
}
export interface ClientAppExports {
  createClientApp(): Application;
}
export interface ClientDevelopmentPatch {
  CLIENT_DEV_PATCH: string;
}
export type ClientScriptAdapter = (source: string) => string;
export interface ClientShutdownMessage {
  type?: unknown;
}
export interface ClientLanguageModule {
  dir: string;
  config: string | null;
  index: string | null;
}
