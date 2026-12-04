import type { AdminSubmitEvent } from "./admin-save-types.ts";
import type { AdminFieldData } from "./admin-field-types.ts";

export interface AdminMatchEventState {
  blindEditorVersion: number;
  blindId: unknown;
  matchEditorVersion: number;
  matchId: number;
  serverOffset: number;
}
export interface AdminMatchEventElements {
  blindEditor: HTMLElement;
  blindName: HTMLInputElement;
  blindData: HTMLTextAreaElement;
  matchEditor: HTMLElement;
}
export interface AdminMatchEventContext {
  state: AdminMatchEventState;
  el<K extends keyof AdminMatchEventElements>(id: K): AdminMatchEventElements[K];
  adminRequests: { sync(): number; assertScope(version: number): unknown; stale(): unknown };
  submitForm(form: HTMLElement, work: () => Promise<void>): unknown;
  editorRequest(
    check: () => void,
    path: string,
    method: "PUT" | "POST",
    body: Record<string, unknown>,
  ): Promise<unknown>;
  run(work: () => unknown | PromiseLike<unknown>): Promise<unknown>;
  openMatch(row: AdminFieldData): Promise<void>;
  readMatchFields(): Record<string, unknown>;
  load(): Promise<unknown>;
}
export interface AdminMatchEventHandlers {
  newBlind(): void;
  submitBlind(event: AdminSubmitEvent): void;
  newMatch(): Promise<unknown>;
  submitMatch(event: AdminSubmitEvent): void;
  closeBlind(): void;
  closeMatch(): void;
}
