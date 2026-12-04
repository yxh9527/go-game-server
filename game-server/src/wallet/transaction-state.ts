export interface SnapshotRuntime {
  wallet?: unknown;
  registry?: { tables?: unknown; roomManager?: unknown; sessions: ReadonlyMap<unknown, unknown> };
}
export interface RollbackSnapshot {
  (): void;
  discard(): void;
}
type SavedDescriptor = Omit<PropertyDescriptor, "value"> & { value?: unknown };
// Preserve object identity: hands, members and pending payouts reference each
// other. Replacing them with JSON copies would break hot-reload recovery.
export function captureGameState(
  runtime: SnapshotRuntime,
  ignored: readonly unknown[] = [],
): RollbackSnapshot {
  const registry = runtime.registry!;
  const skip = new Set<unknown>([runtime, runtime.wallet, ...ignored, ...registry.sessions.keys()]);
  const sessions = new Set<unknown>(registry.sessions.values());
  const records: (() => void)[] = [],
    seen = new Set<object>();
  function visit(value: unknown): void {
    if (
      !value ||
      typeof value !== "object" ||
      skip.has(value) ||
      seen.has(value) ||
      Object.isFrozen(value)
    )
      return;
    if (
      value instanceof Promise ||
      value instanceof WeakMap ||
      value instanceof WeakSet ||
      ArrayBuffer.isView(value)
    )
      return;
    seen.add(value);
    if (value instanceof Map) {
      const map: Map<unknown, unknown> = value;
      const entries = [...map];
      records.push(() => {
        map.clear();
        for (const [k, v] of entries) map.set(k, v);
      });
      for (const [k, v] of entries) {
        visit(k);
        visit(v);
      }
    } else if (value instanceof Set) {
      const set: Set<unknown> = value;
      const entries = [...set];
      records.push(() => {
        set.clear();
        for (const v of entries) set.add(v);
      });
      for (const v of entries) visit(v);
    } else {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
        return;
      // Only plain objects/arrays reach this structural snapshot boundary.
      const object = value as Record<PropertyKey, unknown>;
      const descriptors: Record<PropertyKey, SavedDescriptor> =
        Object.getOwnPropertyDescriptors(value);
      records.push(() => {
        // Distributed eviction can revoke an existing connection while an
        // unrelated financial request awaits its reply. Game rollback cannot
        // reinstate that session's permission to act.
        const superseded = sessions.has(value) && object.superseded === true;
        const unauthenticated =
          sessions.has(value) &&
          descriptors.authenticated?.value === true &&
          object.authenticated === false;
        for (const key of Reflect.ownKeys(value))
          if (
            !Object.hasOwn(descriptors, key) &&
            Object.getOwnPropertyDescriptor(value, key)!.configurable
          )
            delete object[key];
        for (const key of Reflect.ownKeys(descriptors))
          if (key !== "length") Object.defineProperty(value, key, descriptors[key]);
        if (descriptors.length) Object.defineProperty(value, "length", descriptors.length);
        if (superseded) object.superseded = true;
        if (superseded || unauthenticated) object.authenticated = false;
      });
      for (const key of Reflect.ownKeys(descriptors))
        if ("value" in descriptors[key]) visit(descriptors[key].value);
    }
  }
  visit(registry.tables);
  visit(registry.roomManager);
  // Session registry keys are sockets, intentionally excluded from traversal.
  visit(registry.sessions);
  let finished = false;
  const discard = () => {
    finished = true;
    records.length = 0;
    skip.clear();
    seen.clear();
    sessions.clear();
  };
  const restore = () => {
    if (finished) return;
    try {
      for (let i = records.length - 1; i >= 0; i--) records[i]();
    } finally {
      discard();
    }
  };
  // A retained completion callback must not keep a completed transaction's
  // entire room graph alive, or roll it back again after later game actions.
  restore.discard = discard;
  return restore;
}
