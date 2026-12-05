import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createLogServer } from "../../logServer/index";

function collector(dir: string, prefix: string) {
  return createLogServer({ port: 0, prettyPrint: false,
    logFilePath: path.join(dir, prefix + "-main.log"),
    errorLogFilePath: path.join(dir, prefix + "-error.log"),
    ownLogFilePath: path.join(dir, prefix + "-own.log"),
  });
}

test("a second collector cannot touch an owned directory, even using a different port", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "log-owner-"));
  const owner = collector(dir, "owner"), next = collector(dir, "next");
  t.after(async () => {
    await owner.stop();
    await next.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await owner.start();
  await assert.rejects(next.start(), /Cannot claim log directory/);
  assert.ok(!(await readdir(dir)).some(name => name.startsWith("next-")));
  await owner.stop();
  await next.start();
  assert.ok(next.getPort() > 0);
});

test("a crashed directory owner does not leave a stale lock", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "log-crash-"));
  const next = collector(dir, "next");
  const module = new URL("../../logServer/directory-lock.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { claimLogDirectories } from ${JSON.stringify(module)};
    const release = claimLogDirectories([${JSON.stringify(path.join(dir, "main.log"))}]);
    process.once("disconnect", release);
    process.send("ready");
  `], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill("SIGKILL");
    await exit;
    await next.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await once(child, "message", { signal: AbortSignal.timeout(5000) });
  await assert.rejects(next.start(), /Cannot claim log directory/);
  child.kill("SIGKILL");
  await exit;
  await next.start();
  assert.ok(next.getPort() > 0);
});
