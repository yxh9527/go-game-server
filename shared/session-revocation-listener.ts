// Resident transport callback forwards to the current business handler. It
// must not capture the first session controller or its runtime/handler graph.
export function ensureSessionRevocations(
  state: RevocationListenerState,
  distributed: RevocationTransport | null | undefined,
  log: RevocationLogger | undefined,
) {
  if (!distributed) return;
  if (state.distributed === distributed && state.revocationListenerFormat === 1) return;
  state.unsubscribe?.();
  state.distributed = distributed;
  state.revocationListenerFormat = 1;
  state.unsubscribe = distributed.subscribe((message) => {
    try {
      const event = (typeof message === "string" ? JSON.parse(message) : message) as
        RevocationEnvelope | null | undefined;
      if (event?.event === "revoke") state.revokeLogin!(event.loginId, event.reason);
    } catch (error) {
      log?.error?.("invalid distributed session event", (error as { message?: unknown }).message);
    }
  });
}
import type {
  RevocationTransport,
  RevocationListenerState,
  RevocationEnvelope,
  RevocationLogger,
} from "./session-revocation-types.ts";
