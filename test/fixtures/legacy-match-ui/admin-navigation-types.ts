import type { AdminMetadataKind, AdminMetadataOption } from "./admin-field-types.ts";
import type { AdminIssueRequest } from "./admin-operation-types.ts";
import type { AdminUiWork } from "./admin-ui-types.ts";

export interface AdminNavigationState {
  tab: string;
  matches: unknown[];
  blinds: unknown[];
  matchId: number;
  blindId: unknown;
  serverOffset: number;
  originalMatch: Record<string, unknown>;
  operations: unknown[];
  operationId: number;
  originalOperation: Record<string, unknown>;
  metadata: Record<AdminMetadataKind, readonly AdminMetadataOption[]>;
  issueRequest: AdminIssueRequest | null;
  matchEditorVersion: number;
  blindEditorVersion: number;
  operationEditorVersion: number;
  metadataVersion: number;
  lastRefresh: number;
}
export type AdminNavigationRootId =
  | "matches"
  | "blinds"
  | "operations"
  | "matchRows"
  | "blindRows"
  | "operationRows"
  | "operationHead"
  | "financeDetails"
  | "matchFields"
  | "operationFields"
  | "scheduleMatchFields"
  | "matchEditor"
  | "blindEditor"
  | "operationEditor";
export type AdminNavigationElements = Record<AdminNavigationRootId, HTMLElement> &
  Record<"matchData" | "blindData" | "operationData", HTMLTextAreaElement>;
export interface AdminNavigationContext {
  state: AdminNavigationState;
  adminRefresh: { invalidate(): unknown };
  el<K extends keyof AdminNavigationElements>(id: K): AdminNavigationElements[K];
  notice(message: string): unknown;
  run(work: AdminUiWork): Promise<void>;
  load(): Promise<unknown>;
  loadOperations(): Promise<void>;
  openOperation(): Promise<void>;
}
