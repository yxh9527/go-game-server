import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "./types";

type ServiceLoader = (directory: string, entry: string) => Promise<unknown>;

/** Select once at admission. A caller retains the result for the lifetime of its request/competition. */
export function createServiceRelease<T>(
  entry: string,
  base: T,
  prepare: (module: unknown) => T | Promise<T>,
  { directory = process.env.GOGAME_GAME_RELEASES, load = globalThis.loadServiceRelease, log = console }:
    { directory?: string; load?: ServiceLoader; log?: Pick<Logger, "warn" | "info"> } = {},
) {
  if (directory && !path.isAbsolute(directory)) throw new Error("GOGAME_GAME_RELEASES must be absolute");
  const marker = directory && load ? path.join(directory, "active") : undefined;
  let active = { id: "base", value: base }, rejected: string | undefined;
  let checking: Promise<typeof active> | undefined;
  const live = new Map<string, WeakRef<object>>();
  const loading = new Map<string, Promise<T>>();
  async function forId(id: string): Promise<T> {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) throw new Error("Invalid release ID");
    if (id === active.id) return active.value;
    if (id === "base") return base;
    if (!load || !directory) throw new Error(`Cannot recover ${entry} release ${id} without a version directory`);
    const previous = live.get(id)?.deref();
    if (previous) return previous as T;
    let task = loading.get(id);
    if (!task) {
      task = load(path.join(directory, id), entry).then(prepare).then(value => {
        for (const [key, ref] of live) if (!ref.deref()) live.delete(key);
        if ((typeof value === "object" && value !== null) || typeof value === "function")
          live.set(id, new WeakRef(value as object));
        return value;
      }).finally(() => loading.delete(id));
      loading.set(id, task);
    }
    return task;
  }
  let readFailed = false;
  async function readId(marker: string) {
    try {
      const id = (await readFile(marker, "utf8")).trim();
      readFailed = false;
      return id;
    } catch (error) {
      if (!readFailed && (error as NodeJS.ErrnoException).code !== "ENOENT") {
        readFailed = true;
        log.warn?.(`[service-release] ${entry}: cannot read active release`, error);
      }
    }
  }
  async function select(marker: string) {
    let id = await readId(marker);
    while (id !== undefined && id !== active.id && id !== rejected) {
      try {
        const value = await forId(id);
        const observed = await readId(marker);
        if (observed !== id) { id = observed; continue; }
        active = { id, value };
        rejected = undefined;
        log.info?.(`[service-release] ${entry}: ${id} active`);
        break;
      } catch (error) {
        rejected = id;
        log.warn?.(`[service-release] ${entry}: rejected ${id}; keeping ${active.id}`, error);
        id = await readId(marker);
      }
    }
    return active;
  }
  function currentSelection() {
    if (!marker) return Promise.resolve(active);
    return checking ??= select(marker).finally(() => { checking = undefined; });
  }
  return { currentSelection, forId, async current() { return (await currentSelection()).value; } };
}
