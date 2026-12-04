import type { AdminOperationEditorState, AdminOperationElements } from "./admin-operation-types.ts";
import type { createAdminFields } from "./admin-forms.ts";

export type AdminSubmitEvent = Pick<Event, "preventDefault">;
export type AdminSaveElements = Pick<
  AdminOperationElements,
  "operationEditor" | "operationData" | "operationKind" | "operationFields" | "scheduleMatchFields"
>;
export interface AdminOperationSaveData extends Record<string, unknown> {
  match?: Record<string, unknown>;
}
export interface AdminOperationSaveContext extends Pick<
  ReturnType<typeof createAdminFields>,
  "mergeFields" | "cleanMatch"
> {
  state: Pick<AdminOperationEditorState, "operationEditorVersion" | "operationId" | "issueRequest">;
  adminRequests: { sync(): number; assertScope(version: number): unknown; stale(): unknown };
  el<K extends keyof AdminSaveElements>(id: K): AdminSaveElements[K];
  submitForm(form: HTMLElement, work: () => Promise<void>): unknown;
  editorRequest(
    check: () => void,
    path: string,
    method: "PUT" | "POST",
    body: Record<string, unknown>,
  ): Promise<unknown>;
  loadOperations(): Promise<void>;
  notice(message: string): unknown;
}
