export interface IntegrationFile {
  path: string;
  before: string | null;
  after: string | null;
}
export interface AdminIntegrationFile extends IntegrationFile {
  after: string;
}
export interface AdminIntegrationManifest {
  format: 1;
  kind: "gogame-admin-menu";
  files: AdminIntegrationFile[];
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
export interface AdminBuildOptions {
  target?: string;
  output?: string;
}
export interface AdminApplyOptions {
  target?: string;
  bundle?: string;
  apply?: boolean;
}
export interface AdminApplyResult {
  files: number;
  pending: number;
  applied?: number;
  backup?: string;
}
export interface AdminIntegrationChange {
  entry: AdminIntegrationFile;
  source: string;
  destination: string;
}
export interface BackendIntegrationChange {
  item: IntegrationFile;
  source: string;
  destination: string;
}
