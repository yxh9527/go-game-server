import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/** SQLite's OS file lock is released even on SIGKILL; never unlink the lock inode. */
export function claimLogDirectories(files: string[]): () => void {
  const held = new Map<string, DatabaseSync>();
  const release = () => {
    for (const db of held.values()) db.close();
    held.clear();
  };
  try {
    for (const file of files) {
      const dir = path.dirname(file);
      mkdirSync(dir, { recursive: true });
      const real = realpathSync(dir);
      if (held.has(real)) continue;
      const db = new DatabaseSync(path.join(real, ".collector.lock"), { timeout: 0 });
      held.set(real, db);
      try {
        db.exec("BEGIN EXCLUSIVE");
      } catch (cause) {
        throw new Error(`Cannot claim log directory ${real}`, { cause });
      }
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
