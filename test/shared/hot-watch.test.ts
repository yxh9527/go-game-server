import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { watchHot, watchSourceDirectory } from "../../shared/hot-watch.ts";
import { watchHot as hallWatch } from "../../hall/src/hot.ts";
import { watchHot as gameWatch } from "../../game-server/src/hot.ts";
import { watchHot as matchWatch } from "../../match/src/hot.ts";

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  const deadline = Date.now() + 6000;
  while (!check()) {
    assert.ok(Date.now() < deadline, "watcher did not recover");
    await pause(30);
  }
}
function nativeWatcher() {
  return Object.assign(new EventEmitter(), {
    closes: 0,
    unrefs: 0,
    close() {
      this.closes++;
      this.emit("close");
    },
    unref() {
      this.unrefs++;
      return this;
    },
  });
}

test("all service transports use the same resilient watcher", () => {
  assert.equal(hallWatch, watchHot);
  assert.equal(gameWatch, watchHot);
  assert.equal(matchWatch, watchHot);
});

test("EPERM and a temporarily missing entry preserve the listener and old handler, then adopt the restored source", async (t) => {
  const root = fs.mkdtempSync(
    fileURLToPath(new URL("../../cache/hot-watch-recovery-", import.meta.url)),
  );
  const entry = path.join(root, "entry.ts");
  fs.writeFileSync(entry, "export const value = 1;");
  const watchers: ReturnType<typeof nativeWatcher>[] = [];
  t.mock.method(fs, "watch", () => {
    const watcher = nativeWatcher();
    watchers.push(watcher);
    return watcher as unknown as fs.FSWatcher;
  });
  const errors: unknown[] = [];
  let current = { value: 0 };
  const reload = watchHot<{ value: number }>({
    dir: root,
    entry,
    onReload(module) {
      current = module;
    },
    log: {
      error(_message, error) {
        errors.push(error);
      },
    },
  });
  const server = http.createServer((_req, response) => response.end(String(current.value)));
  try {
    await reload("boot");
    const original = current;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    fs.renameSync(entry, entry + ".saving");
    watchers[0].emit("error", Object.assign(new Error("watch unavailable"), { code: "EPERM" }));
    await pause(300);
    assert.equal(current, original);
    assert.equal(await (await fetch(url)).text(), "1");
    fs.writeFileSync(entry, "export const value = 2;");
    await until(() => current.value === 2);
    assert.equal(original.value, 1);
    assert.equal(server.listening, true);
    assert.equal(await (await fetch(url)).text(), "2");
    assert.equal(watchers[0].closes, 1);
    assert.equal(watchers.length, 2);
    assert.equal(errors.length, 1);
  } finally {
    reload.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a synchronous watch failure retries and close cancels subsequent recovery", async (t) => {
  const root = fs.mkdtempSync(
    fileURLToPath(new URL("../../cache/hot-watch-open-", import.meta.url)),
  );
  const watcher = nativeWatcher();
  let opens = 0,
    changes = 0;
  t.mock.method(fs, "watch", () => {
    if (++opens === 1)
      throw Object.assign(new Error("directory being replaced"), { code: "EPERM" });
    return watcher as unknown as fs.FSWatcher;
  });
  const handle = watchSourceDirectory(root, false, () => changes++, { error() {} }).unref();
  try {
    await until(() => opens === 2);
    assert.equal(changes, 1);
    assert.equal(watcher.unrefs, 1);
    handle.close();
    await pause(600);
    assert.equal(opens, 2);
    assert.equal(watcher.closes, 1);
  } finally {
    handle.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
