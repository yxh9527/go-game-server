import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { WebSocketServer } from "ws";

const root = fileURLToPath(new URL("../../", import.meta.url));

async function freePort() {
  const server = net.createServer();
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  const port = (server.address() as import("node:net").AddressInfo).port;
  await new Promise<any>((resolve: (value?: any) => void) => server.close(resolve));
  return port;
}

async function captureLogs(t: TestContext) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const records: { service: string; pid: number; level: number; msg: string }[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      for (const line of data.toString().trimEnd().split("\n")) records.push(JSON.parse(line));
    });
  });
  await once(server, "listening");
  const closed = once(server, "close");
  const drain = () => {
    server.close();
    return closed;
  };
  t.after(() => {
    for (const client of server.clients) client.terminate();
    return drain();
  });
  return { records, drain, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function launch(t: TestContext, workers: number | string) {
  const logs = await captureLogs(t);
  const directory = await fs.mkdtemp(path.join(root, ".tmp-client-cluster-"));
  const port = await freePort();
  const snapshot = JSON.stringify({
    env: "dev",
    server_ip: "127.0.0.1",
    client_web_port: port,
    client_web_workers: workers,
  });
  const child = spawn(process.execPath, ["--import", "tsx", "client-web/src/boot.ts"], {
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...process.env,
      LOG_SERVER_URL: logs.url,
      GOGAME_ENV: "dev",
      IS_DEV: "1",
      GOGAME_SERVICE_CONFIG: snapshot,
    },
  });
  let output = "",
    status;
  const closed = new Promise<any>((resolve: (value?: any) => void) =>
    child.once("close", (code) => {
      status = code;
      resolve(code);
    }),
  );
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  async function waitFor(predicate) {
    const end = Date.now() + 20000;
    while (!predicate(output)) {
      if (status !== undefined || Date.now() > end)
        throw new Error("Cluster did not reach expected state: " + output);
      await new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, 40));
    }
  }
  async function stop() {
    if (status !== undefined) return status;
    if (child.connected) child.send({ type: "client-web:shutdown" });
    else child.kill();
    return closed;
  }
  t.after(async () => {
    await stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { child, port, waitFor, stop, closed, logs, output: () => output };
}

test(
  "client-web workers share one port, serve adapted resources, replace a crashed worker and exit together",
  { timeout: 45000 },
  async (t) => {
    const service = await launch(t, 2);
    const readyPids = (output) =>
      [...output.matchAll(/worker ready slot=\d+ pid=(\d+)/g)].map((match) => Number(match[1]));
    await service.waitFor((output) => readyPids(output).length === 2);
    const initial = readyPids(service.output());
    assert.equal(new Set<any>(initial).size, 2);
    assert.ok(!initial.includes(service.child.pid));
    const expected: [number, string][] = initial.map(pid => [pid, "[client-web] listening"]);
    expected.push([service.child.pid!, "[client-web] primary"]);
    await service.waitFor(() => expected.every(([pid, message]) =>
      service.logs.records.some(r => r.service === "client-web" && r.pid === pid && r.msg.includes(message)),
    ));
    const origin = `http://127.0.0.1:${service.port}`;
    for (const resource of ["/2.0.1279/", "/2.0.1279/assets/main/index.88f4e.js"]) {
      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          fetch(origin + resource, { headers: { Connection: "close" } }),
        ),
      );
      for (const response of responses) {
        assert.equal(response.status, 200);
        const body = await response.text();
        assert.ok(body.length > 100);
        if (resource.endsWith("/")) assert.ok(body.includes("GOGAME-DEV"));
      }
    }
    process.kill(initial[0], "SIGKILL");
    await service.waitFor((output) => readyPids(output).length === 3);
    const replacement = readyPids(service.output())[2];
    assert.ok(!initial.includes(replacement));
    assert.equal(
      (await fetch(origin + "/2.0.1279/", { headers: { Connection: "close" } })).status,
      200,
    );
    assert.equal(await service.stop(), 0);
    // A closed primary must also release its shared listening port.
    await assert.rejects(fetch(origin + "/", { signal: AbortSignal.timeout(2000) }));
  },
);

test("client-web supports explicit single-process mode", { timeout: 30000 }, async (t) => {
  const service = await launch(t, 1);
  await service.waitFor((output) => output.includes("[client-web] listening"));
  assert.ok(!service.output().includes("worker starting"));
  const response = await fetch(`http://127.0.0.1:${service.port}/2.0.1279/`);
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(await service.stop(), 0);
});

test(
  "client-web accepts a numeric-string worker count from production configuration",
  { timeout: 30000 },
  async (t) => {
    const service = await launch(t, "2");
    await service.waitFor((output) => (output.match(/worker ready slot=\d+ pid=\d+/g) || []).length === 2);
    assert.match(service.output(), /primary pid=\d+ workers=2/);
    assert.equal(await service.stop(), 0);
  },
);

test(
  "client-web rejects invalid worker counts before spawning or listening",
  { timeout: 30000 },
  async (t) => {
    const service = await launch(t, 0);
    assert.equal(await service.closed, 1);
    await service.logs.drain();
    assert.match(service.output(), /client_web_workers must be auto or an integer/);
    assert.ok(!service.output().includes("worker starting"));
    assert.ok(service.logs.records.some(record =>
      record.service === "client-web" && record.level === 50 &&
      record.msg.includes("client_web_workers must be auto or an integer"),
    ));
  },
);
