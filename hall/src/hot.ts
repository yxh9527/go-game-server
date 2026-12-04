import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { importHotModule } from "../../shared/hot-import.ts";
import type { HotWatchOptions } from "../../shared/hot-watch-types.ts";

export function watchHot<T = unknown>({
  dir,
  extraDirs = [],
  entry,
  skip,
  onReload,
  log,
}: HotWatchOptions<T>) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let loading = false;
  let pending = false;
  let sequence = 0;

  async function reload(reason: string) {
    if (loading) {
      pending = true;
      return;
    }
    loading = true;
    const version = Date.now() + "-" + ++sequence;
    const url = pathToFileURL(entry).href + `?v=${version}`;
    try {
      const mod = await importHotModule<T>(url, version);
      await onReload(mod, version, reason);
    } catch (err: unknown) {
      log.error("hot reload failed, keep previous module", err);
    } finally {
      loading = false;
      if (pending) {
        pending = false;
        reload("queued");
      }
    }
  }

  for (const watchedDir of [dir, ...extraDirs]) {
    fs.watch(watchedDir, { recursive: true }, (_event, filename) => {
      if (!filename) {
        return;
      }
      const rel = String(filename).replaceAll("\\", "/");
      if (skip && skip(rel)) {
        return;
      }
      if (!rel.endsWith(".ts")) {
        return;
      }
      clearTimeout(timer!);
      timer = setTimeout(() => reload(rel), 150);
    });
  }

  return reload;
}
