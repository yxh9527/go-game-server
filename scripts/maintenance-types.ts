export type DatabaseRole = "manager" | "player";
export type DatabaseNames = Record<DatabaseRole, string>;
/** Consumed YAML fields only. The existing role/name and whole-document
 * comparisons still decide whether a configuration can be changed. */
export interface DatabaseConfigDocument {
  mysql: Record<DatabaseRole, { database: unknown; [field: string]: unknown }>;
  [field: string]: unknown;
}
export interface DatabaseConfigPatch {
  content: string;
  before: DatabaseNames;
  after: DatabaseNames;
}
export interface DatabaseRenameOptions {
  apply?: boolean;
}
export interface DatabaseRenameChange {
  file: string;
  service: string;
  original: Buffer;
  content: Buffer;
  before: DatabaseNames;
  after: DatabaseNames;
}
export interface DatabaseRenameReport {
  target: string;
  apply: boolean;
  changes: { file: string; before: DatabaseNames; after: DatabaseNames }[];
  backup?: string;
}
export interface GoDeclaration {
  name: string;
  text: string;
}
