import type { ControlAuditRecord } from "./types";

export type ControlAuditSink = (record: ControlAuditRecord) => void;

export type ControlAuditLogger = {
  info?(...args: unknown[]): void;
};

let sink: ControlAuditSink | null = null;
let logger: ControlAuditLogger | null = null;

/** Override audit destination (tests / custom collectors). Pass null to clear. */
export function setControlAuditSink(fn: ControlAuditSink | null | undefined) {
  sink = fn ?? null;
}

/** Optional default logger (e.g. runtime.log) when no sink is set. */
export function setControlAuditLogger(log: ControlAuditLogger | null | undefined) {
  logger = log ?? null;
}

export function appendControlAudit(record: ControlAuditRecord) {
  if (sink) {
    sink(record);
    return;
  }
  logger?.info?.("control.decision", record);
}
