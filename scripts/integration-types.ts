export interface IntegrationFile {
  path: string;
  before: string | null;
  after: string | null;
}
/** Only the container fields consumed by the original manifest checks. Entries
 * remain unknown until the existing per-file guards interpret their fields. */
export interface IntegrationManifestInput {
  format?: unknown;
  kind?: unknown;
  files?: unknown;
}
export interface ReviewedBackendSnapshot {
  target: string;
  files: { path: string; sha256: string }[];
  deletions?: string[];
}
export interface BackendIntegrationChange {
  item: IntegrationFile;
  source: string;
  destination: string;
}
