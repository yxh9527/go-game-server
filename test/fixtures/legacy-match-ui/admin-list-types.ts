import type { AdminFieldData } from "./admin-field-types.ts";
import type { AdminRefreshTicket } from "./admin-client-types.ts";
import type { AdminUiWork } from "./admin-ui-types.ts";

export interface AdminListStatus extends Record<string, unknown> {
  archived?: unknown;
  locked?: unknown;
  serverNow?: number;
  lateOpen?: boolean;
  lateDeadline?: number;
  lateLevel?: number;
  pause?: { paused?: unknown };
  paymentsPending?: number;
  refundsPending?: number;
  refundsCompleted?: number;
  prizesPending?: number;
  prizesPaid?: number;
  cancelReason?: unknown;
  errors?: readonly { userId?: unknown; message?: unknown }[];
}
export interface AdminListRow extends AdminFieldData {
  id?: unknown;
  name?: unknown;
  payload?: unknown;
  data?: unknown;
  admin?: AdminListStatus;
}
export interface AdminMatchListRow extends AdminListRow {
  tournament_clock?: {
    pauseRequested?: unknown;
    pauseAt?: number | null;
    autoPauseIndex?: unknown;
    nextBlindAt?: number;
  };
}
export interface AdminListState {
  tab: string;
  matches: AdminMatchListRow[];
  blinds: AdminListRow[];
  operations: AdminListRow[];
  serverOffset: number;
  blindEditorVersion: number;
  blindId: unknown;
  operationListVersion: number;
}
export interface AdminListElements {
  matchRows: HTMLElement;
  blindRows: HTMLElement;
  blindEditor: HTMLElement;
  financeDetails: HTMLElement;
  blindName: HTMLInputElement;
  blindData: HTMLTextAreaElement;
  stateFilter: HTMLSelectElement;
  showArchived: HTMLInputElement;
  pendingOnly: HTMLInputElement;
  operationKind: HTMLSelectElement;
  operationHead: HTMLElement;
  operationRows: HTMLElement;
  operationHint: HTMLElement;
}
/** List responses retain the existing server projection. The browser does not
 * validate every field when it assigns a received row collection. */
export interface AdminListContext {
  state: AdminListState;
  states: readonly string[];
  document: Pick<Document, "createElement">;
  el<K extends keyof AdminListElements>(id: K): AdminListElements[K];
  adminRequests: { sync(): number; assertScope(version: number): unknown; stale(): unknown };
  adminRefresh: {
    foreground(): AdminRefreshTicket<number, string>;
    finish(ticket: AdminRefreshTicket<number, string>): unknown;
  };
  viewRequest<T>(ticket: AdminRefreshTicket<number, string>, path: string): Promise<T>;
  api(path: string, method?: string, body?: unknown): Promise<unknown>;
  button(label: string, work: AdminUiWork): HTMLButtonElement;
  cell(row: HTMLElement, text: unknown): HTMLTableCellElement;
  notice(message: unknown): unknown;
  confirm(message: string): boolean;
  prompt(message: string): string | null;
  openMatch(row: AdminMatchListRow): Promise<void>;
  openOperation(row: AdminListRow): Promise<void>;
  openIssue(row: AdminListRow): void;
}
