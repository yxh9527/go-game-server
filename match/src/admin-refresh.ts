import type {
  AdminRefreshOptions,
  AdminRefreshTicket,
  AdminRefreshKind,
} from "./admin-client-types.ts";
// Only two current read tickets are retained: foreground and background.
// Navigation invalidates their UI ownership; it never retries a mutation.
export function createAdminRefresh<Scope, View>({
  view,
  scope,
  assertScope,
  stale,
}: AdminRefreshOptions<Scope, View>) {
  let epoch = 0,
    sequence = 0,
    foreground: AdminRefreshTicket<Scope, View> | null = null,
    background: AdminRefreshTicket<Scope, View> | null = null;
  function begin(kind: AdminRefreshKind): AdminRefreshTicket<Scope, View> | null {
    const identity = scope();
    if (kind === "background" && (foreground || background)) return null;
    const ticket = { epoch, sequence: ++sequence, view: view(), scope: identity, kind };
    if (kind === "foreground") {
      foreground = ticket;
      background = null;
    } else background = ticket;
    return ticket;
  }
  return {
    foreground: () => begin("foreground")!,
    background: () => begin("background"),
    assertCurrent(ticket: AdminRefreshTicket<Scope, View>) {
      assertScope(ticket.scope);
      if (
        ticket.epoch !== epoch ||
        ticket.sequence !== sequence ||
        ticket.view !== view() ||
        (ticket.kind === "foreground" ? foreground : background) !== ticket
      )
        throw stale();
    },
    finish(ticket: AdminRefreshTicket<Scope, View> | null) {
      if (foreground === ticket) foreground = null;
      if (background === ticket) background = null;
    },
    invalidate() {
      epoch++;
      foreground = null;
      background = null;
    },
    stats() {
      return { foregroundReads: foreground ? 1 : 0, backgroundReads: background ? 1 : 0 };
    },
  };
}
