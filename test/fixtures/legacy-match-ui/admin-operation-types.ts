import type { AdminFieldData } from "./admin-field-types.ts";
import type { createAdminFields } from "./admin-forms.ts";

export interface AdminIssueRequest {
  id: unknown;
  count: number;
  userId: number;
  requestId: string;
}
export interface AdminOperationEditorState {
  operationEditorVersion: number;
  operationId: number;
  originalOperation: Record<string, unknown>;
  issueRequest: AdminIssueRequest | null;
}
export interface AdminOperationElements {
  operationEditor: HTMLElement;
  operationData: HTMLTextAreaElement;
  operationKind: HTMLSelectElement;
  operationFields: HTMLElement;
  scheduleMatchFields: HTMLElement;
  operationTitle: HTMLElement;
}
export interface AdminOperationContext extends Pick<
  ReturnType<typeof createAdminFields>,
  "inputField" | "buildMatchFields"
> {
  state: AdminOperationEditorState;
  document: Pick<Document, "createElement">;
  adminRequests: { sync(): number; assertScope(version: number): unknown; stale(): unknown };
  el<K extends keyof AdminOperationElements>(id: K): AdminOperationElements[K];
  setEditorLoading(element: HTMLElement, loading: boolean): unknown;
  fetchMetadata(): Promise<void>;
  getRandomValues(array: Uint8Array): Uint8Array;
}
export type AdminOperationRow = AdminFieldData;
