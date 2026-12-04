import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { importHotModule } from "./hot-import.ts";
import type { HotWatchOptions } from "./hot-watch-types.ts";

type WatchLog = HotWatchOptions<unknown>["log"];

export function temporarySourceError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return ["ENOENT", "EACCES", "EPERM", "EBUSY", "ERR_HOT_SOURCE_CHANGED"].includes(code || "");
}

// Watch the containing directory, not a file inode which an atomic save replaces.
// A failed native watcher is closed and retried; polling covers edits made while
// Windows has the directory temporarily unavailable.
export function watchSourceDirectory(
  directory: string,
  recursive: boolean,
  changed: (filename: string | null) => void,
  log: WatchLog,
) {
  let watcher: fs.FSWatcher | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let referenced = true;
  let snapshot: string | undefined;

  function fingerprint(): string | undefined {
    try {
      const entries = fs.readdirSync(directory, { recursive }).map(String).sort();
      return entries
        .filter((file) => /\.[cm]?[jt]s$/.test(file))
        .map((file) => {
          const stat = fs.statSync(path.join(directory, file));
          return `${file}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        })
        .join("\n");
    } catch {
      return undefined;
    }
  }

  function schedule() {
    if (closed || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      const next = fingerprint();
      if (next !== undefined && next !== snapshot) {
        snapshot = next;
        changed(null);
      }
      open(true);
    }, 500);
    if (!referenced) retry.unref();
  }

  function open(recovering = false) {
    if (closed) return;
    try {
      const next = fs.watch(directory, { recursive }, (_event, filename) => {
        changed(filename == null ? null : String(filename));
      });
      watcher = next;
      let failed = false;
      const unavailable = (error?: Error) => {
        if (closed || failed || watcher !== next) return;
        failed = true;
        watcher = undefined;
        if (error) log.error(`source watcher failed, retrying: ${directory}`, error);
        next.close();
        changed(null);
        schedule();
      };
      next.on("error", unavailable);
      next.on("close", () => unavailable());
      if (!referenced) next.unref();
      if (recovering) changed(null);
    } catch (error) {
      if (!recovering) log.error(`source watcher unavailable, retrying: ${directory}`, error);
      schedule();
    }
  }

  snapshot = fingerprint();
  open();
  return {
    close() {
      closed = true;
      clearTimeout(retry);
      watcher?.close();
      watcher = undefined;
    },
    unref() {
      referenced = false;
      watcher?.unref();
      retry?.unref();
      return this;
    },
  };
}

export function watchHot<T = unknown>({
  dir,
  extraDirs = [],
  entry,
  skip,
  onReload,
  log,
}: HotWatchOptions<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let loading = false;
  let pending = false;
  let closed = false;
  let sequence = 0;
  let temporaryFailures = 0;

  function schedule(reason: string, delay = 150) {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void reload(reason), delay);
    timer.unref();
  }

  async function reload(reason: string): Promise<void> {
    if (closed) return;
    if (loading) {
      pending = true;
      return;
    }
    loading = true;
    const version = Date.now() + "-" + ++sequence;
    try {
      const mod = await importHotModule<T>(pathToFileURL(entry).href + `?v=${version}`, version);
      if (!closed) await onReload(mod, version, reason);
      temporaryFailures = 0;
    } catch (error) {
      if (temporarySourceError(error)) {
        if (++temporaryFailures === 4)
          log.error("hot source unavailable, keep previous module", error);
        schedule(reason, 500);
      } else {
        log.error("hot reload failed, keep previous module", error);
      }
    } finally {
      loading = false;
      if (pending) {
        pending = false;
        schedule("queued");
      }
    }
  }

  const watchers = [dir, ...extraDirs].map((directory) =>
    watchSourceDirectory(
      directory,
      true,
      (filename) => {
        const relative = filename?.replaceAll("\\", "/");
        if (relative && ((skip && skip(relative)) || !/\.[cm]?[jt]s$/.test(relative))) return;
        schedule(relative || "watch-recovered");
      },
      log,
    ),
  );
  return Object.assign(reload, {
    close() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
  });
}
