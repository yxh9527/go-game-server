import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { createLogServer } from "../../logServer/index";
import { LogWriter } from "../../logServer/logWriter";

function options(dir: string, port = 0) {
  return {
    listenHost: "127.0.0.1", port, prettyPrint: false,
    logFilePath: path.join(dir, "main.log"),
    errorLogFilePath: path.join(dir, "error.log"),
    ownLogFilePath: path.join(dir, "log.log"),
  };
}

test("a duplicate listener fails before opening logs and can retry after shutdown", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "log-owner-"));
  const owner = createLogServer(options(dir));
  t.after(async () => {
    await owner.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await owner.start();
  const port = owner.getPort();
  const next = createLogServer(options(path.join(dir, "next"), port));
  try {
    await assert.rejects(next.start(), /Cannot listen on/);
    await owner.stop();
    assert.deepEqual((await readdir(dir)).sort(), ["error.log", "log.log", "main.log"]);
    await next.start();
    assert.equal(next.getPort(), port);
  } finally {
    await next.stop();
  }
});

test("neither readiness nor log ingestion accepts a handshake until writers are ready", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "log-start-"));
  const server = createLogServer(options(dir));
  const gate = Promise.withResolvers<void>();
  const create = LogWriter.create;
  t.mock.method(LogWriter, "create", async (...args: Parameters<typeof create>) => {
    await gate.promise;
    return create(...args);
  });
  const starting = server.start();
  t.after(async () => {
    gate.resolve();
    await starting;
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `ws://127.0.0.1:${server.getPort()}`;
  for (const route of ["/ready", "/logs"]) {
    const client = new WebSocket(url + route);
    await assert.rejects(once(client, "open"), /Unexpected server response/);
  }
  gate.resolve();
  await starting;
  const ready = new WebSocket(url + "/ready");
  const [identity] = await once(ready, "message");
  assert.equal(String(identity), process.env.GOGAME_LOGSERVER_START_ID ?? "ready");
});

test("another process cannot share the port but can take over immediately after a crash", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "log-crash-"));
  const module = new URL("../../logServer/index.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { createLogServer } from ${JSON.stringify(module)};
    const server = createLogServer(${JSON.stringify(options(dir))});
    await server.start();
    process.once("disconnect", server.stop);
    process.send(server.getPort());
  `], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill("SIGKILL");
    await exit;
    await rm(dir, { recursive: true, force: true });
  });
  const [port] = await once(child, "message", { signal: AbortSignal.timeout(5000) });
  const next = createLogServer(options(dir, port));
  try {
    await assert.rejects(next.start(), /Cannot listen on/);
    child.kill("SIGKILL");
    await exit;
    await next.start();
    assert.equal(next.getPort(), port);
  } finally {
    await next.stop();
  }
});
