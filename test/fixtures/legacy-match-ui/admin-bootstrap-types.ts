import type { AdminListElements } from "./admin-list-types.ts";
import type { AdminNavigationElements } from "./admin-navigation-types.ts";
import type { AdminOperationElements } from "./admin-operation-types.ts";
import type { AdminMatchEditorElements } from "./admin-editor-types.ts";
import type { AdminRequestsOptions } from "./admin-client-types.ts";

export type AdminPageElements = AdminListElements &
  AdminNavigationElements &
  AdminOperationElements &
  AdminMatchEditorElements & {
    token: HTMLInputElement;
    agent: HTMLInputElement;
    notice: HTMLElement;
    matchesTab: HTMLButtonElement;
    blindsTab: HTMLButtonElement;
    operationsTab: HTMLButtonElement;
    refresh: HTMLButtonElement;
    newBlind: HTMLButtonElement;
    newMatch: HTMLButtonElement;
    closeBlind: HTMLButtonElement;
    closeMatch: HTMLButtonElement;
    newOperation: HTMLButtonElement;
    closeOperation: HTMLButtonElement;
  };
export interface AdminPageFactories {
  createAdminRequests: typeof import("./admin-requests.ts").createAdminRequests;
  createAdminSubmissions: typeof import("./admin-submissions.ts").createAdminSubmissions;
  createAdminRefresh: typeof import("./admin-refresh.ts").createAdminRefresh;
  createAdminUi: typeof import("./admin-forms.ts").createAdminUi;
  createAdminLists: typeof import("./admin-forms.ts").createAdminLists;
  createAdminNavigation: typeof import("./admin-forms.ts").createAdminNavigation;
  createAdminMatchEvents: typeof import("./admin-forms.ts").createAdminMatchEvents;
  createAdminFields: typeof import("./admin-forms.ts").createAdminFields;
  createAdminMatchEditor: typeof import("./admin-forms.ts").createAdminMatchEditor;
  createAdminOperationEditor: typeof import("./admin-forms.ts").createAdminOperationEditor;
  createAdminOperationSubmissions: typeof import("./admin-forms.ts").createAdminOperationSubmissions;
  installAdminPolling: typeof import("./admin-forms.ts").installAdminPolling;
}
export interface AdminBootstrapContext {
  document: Pick<Document, "getElementById" | "createElement" | "createTextNode" | "hidden">;
  location: Pick<Location, "pathname">;
  fetch: NonNullable<AdminRequestsOptions["send"]>;
  crypto: Pick<Crypto, "getRandomValues">;
  setInterval(work: () => void, delay: number): unknown;
  clearInterval(timer: unknown): unknown;
  addEventListener(event: "pagehide", work: () => void, options: { once: true }): unknown;
  confirm(message: string): boolean;
  prompt(message: string): string | null;
  factories: AdminPageFactories;
}
