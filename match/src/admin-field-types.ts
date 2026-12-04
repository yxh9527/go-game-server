export type AdminInputType = "text" | "number" | "date" | "check" | "select";
export type AdminMetadataKind = "tickets" | "blinds" | "awards";
export type AdminFieldDefinition = readonly [
  key: string,
  label: string,
  type: Exclude<AdminInputType, "select"> | AdminMetadataKind,
  min?: number,
];
export interface AdminMetadataOption {
  id: unknown;
  name?: unknown;
  disabled?: unknown;
}
export interface AdminFieldData extends Record<string, unknown> {
  admin?: { locked?: unknown };
}
export interface AdminFieldContext {
  document: Pick<Document, "createElement" | "createTextNode">;
  getMetadata(): Partial<Record<AdminMetadataKind, readonly AdminMetadataOption[]>>;
}
