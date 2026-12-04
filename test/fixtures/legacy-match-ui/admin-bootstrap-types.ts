import type { AdminListElements } from "./admin-list-types";
import type { AdminNavigationElements } from "./admin-navigation-types";
import type { AdminOperationElements } from "./admin-operation-types";
import type { AdminMatchEditorElements } from "./admin-editor-types";
import type { AdminRequestsOptions } from "./admin-client-types";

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
  createAdminRequests: typeof import("./admin-requests").createAdminRequests;
  createAdminSubmissions: typeof import("./admin-submissions").createAdminSubmissions;
  createAdminRefresh: typeof import("./admin-refresh").createAdminRefresh;
  createAdminUi: typeof import("./admin-forms").createAdminUi;
  createAdminLists: typeof import("./admin-forms").createAdminLists;
  createAdminNavigation: typeof import("./admin-forms").createAdminNavigation;
  createAdminMatchEvents: typeof import("./admin-forms").createAdminMatchEvents;
  createAdminFields: typeof import("./admin-forms").createAdminFields;
  createAdminMatchEditor: typeof import("./admin-forms").createAdminMatchEditor;
  createAdminOperationEditor: typeof import("./admin-forms").createAdminOperationEditor;
  createAdminOperationSubmissions: typeof import("./admin-forms").createAdminOperationSubmissions;
  installAdminPolling: typeof import("./admin-forms").installAdminPolling;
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
