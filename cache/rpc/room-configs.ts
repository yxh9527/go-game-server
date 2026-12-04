import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { watchSourceDirectory, temporarySourceError } from "../../shared/hot-watch.ts";
import type { GameRuntime } from "../../shared/types.ts";
import type { DevelopmentRoomConfigRuntime } from "./room-config-types.ts";

// Only dev's immutable room seeds are replaced. Wallets, matches and resident
// tables remain owned by their existing stores during business hot updates.
export async function refreshRoomConfigs(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as DevelopmentRoomConfigRuntime;
  const store = runtime.rpc?.lobby?.store;
  if (!store) return; // Injected test/online adapters keep their own config source.
  const file = new URL("./seed.ts", import.meta.url);
  const refresh = async () => {
    const version = fs.statSync(file).mtimeMs;
    const { seedRooms } = (await import(file.href + "?v=" + version)) as typeof import("./seed.ts");
    store.listRooms = async () => seedRooms();
    const rows = await store.listRooms();
    if (runtime.roomStore) runtime.roomStore.replace(rows);
    if (Array.isArray(runtime.configs)) runtime.configs = rows;
  };
  await refresh();
  if (!runtime.devRoomConfigWatcher) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let loading = false;
    let pending = false;
    const schedule = () => {
      if (closed) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (loading) {
          pending = true;
          return;
        }
        loading = true;
        try {
          await refresh();
        } catch (error) {
          if (temporarySourceError(error)) pending = true;
          else runtime.log?.error?.("reload dev room seeds failed", error);
        } finally {
          loading = false;
          if (pending) {
            pending = false;
            schedule();
          }
        }
      }, 150);
      timer.unref();
    };
    const directoryWatch = watchSourceDirectory(
      fileURLToPath(new URL("./", file)),
      false,
      (filename) => {
        if (filename == null || filename === "seed.ts") schedule();
      },
      { error: (message, error) => runtime.log?.error?.(message, error) },
    );
    const watcher = {
      close() {
        closed = true;
        clearTimeout(timer);
        directoryWatch.close();
      },
      unref() {
        directoryWatch.unref();
        return this;
      },
    };
    watcher.unref();
    runtime.devRoomConfigWatcher = watcher;
  }
}
