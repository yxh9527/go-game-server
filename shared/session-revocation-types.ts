export interface RevocationTransport {
  subscribe(listener: (message: unknown) => void): () => void;
}
export interface RevocationListenerState {
  distributed?: RevocationTransport | null;
  revocationListenerFormat?: number;
  unsubscribe?: () => void;
  revokeLogin?(loginId: unknown, reason?: unknown): void;
}
export interface RevocationEnvelope {
  event?: unknown;
  loginId?: unknown;
  reason?: unknown;
}
export interface RevocationLogger {
  error?(...values: unknown[]): void;
}
