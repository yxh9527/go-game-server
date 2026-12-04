import type {
  AdminMetadataKind,
  AdminMetadataOption,
  AdminFieldData,
} from "./admin-field-types.ts";
import type { createAdminFields } from "./admin-forms.ts";

export interface AdminMatchEditorState {
  metadata: Record<AdminMetadataKind, readonly AdminMetadataOption[]>;
  metadataVersion: number;
  matchEditorVersion: number;
  matchId: number;
  originalMatch: Record<string, unknown>;
}
export interface AdminMatchEditorElements {
  matchEditor: HTMLElement;
  matchFields: HTMLElement;
  matchTitle: HTMLElement;
  matchData: HTMLTextAreaElement;
}
export interface AdminMatchEditorContext extends Pick<
  ReturnType<typeof createAdminFields>,
  "buildMatchFields" | "mergeFields" | "cleanMatch"
> {
  state: AdminMatchEditorState;
  adminRequests: { sync(): number; assertScope(version: number): unknown; stale(): unknown };
  api(path: string): Promise<unknown>;
  el<K extends keyof AdminMatchEditorElements>(id: K): AdminMatchEditorElements[K];
  setEditorLoading(element: HTMLElement, loading: boolean): unknown;
}
export type AdminEditorRow = AdminFieldData;
