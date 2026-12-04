import type { Metadata } from "@grpc/grpc-js";

export interface StorageMessage {
  phase: string;
  payload: string;
}
export interface StorageRequest {
  operation: string;
  payload: string;
}
export interface StorageRpcError extends Error {
  code: number;
  status?: number;
}
export interface StorageCallOptions {
  deadline: Date;
}
export interface StorageMatchStream {
  on(event: "error", listener: (error: StorageRpcError) => void): unknown;
  on(event: "data", listener: (message: StorageMessage) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  write(request: StorageRequest): unknown;
  end(): unknown;
  cancel(): unknown;
}
export interface StorageClient {
  Call(
    request: StorageRequest,
    metadata: Metadata | undefined,
    options: StorageCallOptions,
    callback: (error: StorageRpcError | null | undefined, response?: StorageMessage) => void,
  ): unknown;
  MatchTransaction(metadata: Metadata | undefined, options: StorageCallOptions): StorageMatchStream;
  close(): unknown;
}
/** JSON fields are interpreted only as far as the original snapshot guard. */
export interface StorageRawMatchSnapshot {
  row?: { id?: unknown; [field: string]: unknown } | null;
  state?: { registrations?: unknown; outbox?: unknown; [field: string]: unknown } | null;
}
export interface StorageMatchDocument {
  row: { id?: unknown; [field: string]: unknown };
  state: { registrations: unknown; outbox: unknown[]; [field: string]: unknown };
  [field: string]: unknown;
}
export type StorageMatchStage = "begin" | "absent" | "working" | "commit" | "committed";
export type StorageMatchWork<T> = (document: StorageMatchDocument) => T | PromiseLike<T>;
export interface StorageTransportOptions {
  metadata?: Metadata;
  timeoutMs?: number;
  transactionTimeoutMs?: number;
}
export interface StorageTransport {
  /** T is the caller's provider contract; parsing JSON does not validate T. */
  call<T = unknown>(operation: string, payload?: unknown): Promise<T>;
  withMatch<T>(id: unknown, work: StorageMatchWork<T>): Promise<T | null>;
  close(): void;
}
export interface StorageCached {
  address: string;
  token: string;
  transport: StorageTransport;
}
export interface StorageOpening {
  address: string;
  token: string;
  promise: Promise<StorageTransport>;
}
