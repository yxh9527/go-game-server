export interface AdminIdentity {
  token: string;
  agent: string;
}
export interface AdminRequestOptions {
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  cache: "no-store";
  signal: AbortSignal;
}
export interface AdminResponse {
  ok: boolean;
  json(): Promise<unknown>;
}
export interface AdminRequestsOptions {
  identity(): AdminIdentity;
  send?: (url: string, options: AdminRequestOptions) => Promise<AdminResponse>;
  timeoutMs?: number;
  onIdentityChange?: () => unknown;
}
export interface AdminResponseEnvelope {
  code?: unknown;
  msg?: unknown;
  data?: unknown;
}
export type AdminRefreshKind = "foreground" | "background";
export interface AdminRefreshTicket<Scope, View> {
  epoch: number;
  sequence: number;
  view: View;
  scope: Scope;
  kind: AdminRefreshKind;
}
export interface AdminRefreshOptions<Scope, View> {
  view(): View;
  scope(): Scope;
  assertScope(expected: Scope): unknown;
  stale(): unknown;
}
