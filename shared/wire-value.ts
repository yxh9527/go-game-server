/** JSON values received from untrusted HTTP, WebSocket and gRPC payloads. */
export type WirePrimitive = string | number | boolean | null;
export type WireValue = WirePrimitive | WireValue[] | WireObject;
export interface WireObject {
  [field: string]: WireValue;
}

/** Narrow an already decoded JSON value; this is not an arbitrary-object validator. */
export function isWireObject(value: WireValue | undefined): value is WireObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
