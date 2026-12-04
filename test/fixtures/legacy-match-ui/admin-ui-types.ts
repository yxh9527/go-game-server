import type { createAdminSubmissions } from "./admin-submissions.ts";
import type { AdminRefreshTicket } from "./admin-client-types.ts";

export interface AdminUiError {
  staleAdminRequest?: unknown;
  message?: unknown;
}
export type AdminUiWork = () => unknown | PromiseLike<unknown>;
export interface AdminUiContext {
  document: Pick<Document, "createElement">;
  el(id: "notice"): HTMLElement;
  adminRequests: { sync(): number };
  adminSubmissions: ReturnType<typeof createAdminSubmissions>;
  api(path: string, method?: string, body?: unknown): Promise<unknown>;
  adminRefresh: { assertCurrent(ticket: AdminRefreshTicket<number, string>): unknown };
}
export interface AdminPollingRow extends Record<string, unknown> {
  admin?: { serverNow?: number };
}
export interface AdminPollingState {
  tab: string;
  lastRefresh: number;
  matches: AdminPollingRow[];
  serverOffset: number;
}
export interface AdminPollingContext {
  state: AdminPollingState;
  document: Pick<Document, "hidden">;
  el(id: "token"): HTMLInputElement;
  adminRequests: { sync(): number };
  adminRefresh: {
    background(): AdminRefreshTicket<number, string> | null;
    finish(ticket: AdminRefreshTicket<number, string>): unknown;
  };
  renderMatches(): unknown;
  run(work: AdminUiWork): Promise<void>;
  viewRequest(ticket: AdminRefreshTicket<number, string>, path: string): Promise<AdminPollingRow[]>;
  setInterval(work: () => void, delay: number): unknown;
  clearInterval(timer: unknown): unknown;
  addEventListener(event: "pagehide", work: () => void, options: { once: true }): unknown;
}
