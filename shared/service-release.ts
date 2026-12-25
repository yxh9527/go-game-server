import type { HotSource } from "./hot-import";
import type { Logger } from "./types";

/** 文件事件在后台准备完整候选；请求只捕获一次已经发布的内存引用。 */
export function createServiceRelease<T>(
  entry: string,
  base: T,
  prepare: (module: unknown) => T | Promise<T>,
  { source = globalThis.hotSource?.(entry), log = console, onChange }: {
    source?: HotSource | null;
    log?: Pick<Logger, "warn" | "info">;
    onChange?: (id: string, value: T) => void;
  } = {},
) {
  const initial = { id: source?.id ?? "base", value: base };
  let active = initial;
  const live = new Map<string, WeakRef<object>>();
  const loading = new Map<string, Promise<T>>();
  async function forId(id: string): Promise<T> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) throw new Error("Invalid release ID");
    if (id === active.id) return active.value;
    if (id === initial.id) return base;
    if (!source) throw new Error(`Cannot recover ${entry} release ${id}`);
    const previous = live.get(id)?.deref();
    if (previous) return previous as T;
    let task = loading.get(id);
    if (!task) {
      task = source.load(id).then(prepare).then(value => {
        for (const [key, ref] of live) if (!ref.deref()) live.delete(key);
        if ((typeof value === "object" && value !== null) || typeof value === "function")
          live.set(id, new WeakRef(value as object));
        return value;
      }).finally(() => { loading.delete(id); });
      loading.set(id, task);
    }
    return task;
  }
  source?.watch(async (id, current) => {
    if (id === active.id) return;
    try {
      const value = await forId(id);
      if (!current()) return;
      active = { id, value };
      onChange?.(id, value);
      log.info?.(`[hot-import] ${entry}: ${id} loaded`);
    } catch (error) {
      log.warn?.(`[hot-import] ${entry}: rejected ${id}; keeping ${active.id}`, error);
    }
  });
  return { currentSelection: () => active, current: () => active.value, forId };
}
