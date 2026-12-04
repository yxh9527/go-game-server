/** A trusted hall window supplies this existing optional loading hook. The
 * return value is forwarded as-is by the original wrapper. */
export interface HallDevLoading {
  (this: unknown, on: boolean): unknown;
  __gogame?: boolean;
}
export type HallDevWindow = Window & { $loading?: HallDevLoading };
/** The original handler only reads type. Parsing JSON does not validate the
 * other fields or turn this into a complete client protocol schema. */
export interface HallDevMessage {
  type?: unknown;
}
