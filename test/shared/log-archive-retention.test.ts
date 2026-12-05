import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { ArchiveQueue } from "../../logServer/archiveQueue";

test("error archives expire after startup without another rotation", { timeout: 5_000 }, async (t) => {
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;
  const now = Date.UTC(2026, 2, 16, 12);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "idle-archive-"));
  const events = new EventEmitter();
  const queue = new ArchiveQueue({
    logFilePath: path.join(directory, "error.log"),
    maxPendingArchiveBytes: 1024,
    retentionMs: 15 * day,
    onArchiveRemoved: (file, reason) => { events.emit("removed", file, reason); },
  });
  t.after(async () => {
    await queue.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const makeArchive = async (name: string, ageMs: number) => {
    const file = path.join(directory, `error.${name}.1.log.gz`);
    await fs.writeFile(file, gzipSync("archived error line\n"));
    const mtime = new Date(now - ageMs);
    await fs.utimes(file, mtime, mtime);
    return file;
  };
  const expired = await makeArchive("2026-02-28", 16 * day);
  const expiresSoon = await makeArchive("2026-03-01", 15 * day - hour / 2);
  const newer = await makeArchive("2026-03-02", 14 * day);

  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  const startupRemoval = once(events, "removed");
  queue.start();
  assert.deepEqual(await startupRemoval, [expired, "expired"]);
  await fs.access(expiresSoon);

  const idleRemoval = once(events, "removed");
  t.mock.timers.tick(hour);
  assert.deepEqual(await idleRemoval, [expiresSoon, "expired"]);
  await assert.rejects(fs.access(expiresSoon), { code: "ENOENT" });
  await fs.access(newer);
});
