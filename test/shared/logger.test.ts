import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, on, once } from "node:events";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { createLogServer } from "../../logServer/index";
import { createPrettyLogFormatter } from "../../logServer/utils/logger";
import { LogServerStream } from "../../shared/logServerStream";
import { createServiceLogger } from "../../shared/logger";

test("service logger delivers queued records after a failed handshake and a lost connection", async (t) => {
  const http = createServer();
  const ws = new WebSocketServer({ noServer: true });
  const events = new EventEmitter();
  const signal = AbortSignal.timeout(8_000);
  // Reject real upgrade requests while offline. No sleeps or races to reclaim a TCP port.
  let online = false;
  http.on("upgrade", (request, socket, head) => {
    if (!online) {
      socket.destroy();
      events.emit("offline");
      return;
    }
    ws.handleUpgrade(request, socket, head, (client) => {
      client.on("message", (data) => events.emit("record", JSON.parse(data.toString()), request.url));
    });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening", { signal });
  const address = http.address();
  assert.ok(address && typeof address === "object");
  const url = new URL(`ws://127.0.0.1:${address.port}/logs?region=test`);
  const previousUrl = process.env.LOG_SERVER_URL;
  process.env.LOG_SERVER_URL = url.href;
  const service = "match & replay";
  const instanceId = "node & replay";
  const rejected = once(events, "offline", { signal });
  const records = on(events, "record", { signal });
  const { log, close } = createServiceLogger(service, instanceId);
  t.after(async () => {
    if (previousUrl === undefined) delete process.env.LOG_SERVER_URL;
    else process.env.LOG_SERVER_URL = previousUrl;
    await close();
    for (const client of ws.clients) client.terminate();
    ws.close();
    const stopped = once(http, "close");
    http.close();
    await stopped;
  });

  await rejected;
  const warn = t.mock.method(console, "warn", () => {});
  log.warn("startup %d", 17);
  assert.deepEqual(warn.mock.calls[0].arguments, ["startup %d", 17]);
  online = true;
  const [first, path] = (await records.next()).value;
  const target = new URL(path, url);
  assert.equal(target.pathname, "/logs");
  assert.equal(target.searchParams.get("region"), "test");
  assert.equal(target.searchParams.get("service"), service);
  assert.equal(target.searchParams.get("instanceId"), instanceId);
  assert.equal(target.searchParams.get("pid"), String(process.pid));
  assert.equal(first.msg, "startup 17");
  assert.equal(first.level, 40);
  assert.equal(first.service, service);
  assert.equal(first.instanceId, instanceId);
  assert.equal(first.pid, process.pid);

  online = false;
  const disconnected = once(events, "offline", { signal });
  for (const client of ws.clients) client.terminate();
  await disconnected;
  t.mock.method(console, "error", () => {});
  log.warn("queued first");
  log.warn("x".repeat(8 * 1024 * 1024)); // serialized record cannot fit, but the backlog can
  log.error("queued second");
  online = true;
  const [drop] = (await records.next()).value;
  assert.match(drop.msg, /dropped 1 log entries/);
  const [second] = (await records.next()).value;
  const [third] = (await records.next()).value;
  assert.deepEqual([second.msg, second.level, third.msg, third.level], ["queued first", 40, "queued second", 50]);
  assert.equal(third.severity, "error");
  assert.equal(third.service, service);
  assert.equal(third.pid, process.pid);
  await records.return();
});

test("offline fallback preserves the last 100,000 entries, subject to 100 MiB in total", async () => {
  const offline = () => new LogServerStream({ url: "offline:", flushTimeoutMs: 0 });
  async function fallbackDigest(stream: LogServerStream) {
    const received = createHash("sha256");
    const write = process.stderr.write;
    // Digest the actual fallback output without storing 100k mock calls or sending 100k frames.
    process.stderr.write = (chunk) => { received.update(chunk); return true; };
    try {
      const closed = once(stream, "close");
      stream.end();
      await closed;
    } finally {
      process.stderr.write = write;
    }
    return received.digest("hex");
  }

  const byCount = offline();
  const expected = createHash("sha256");
  byCount.write("oldest\n");
  byCount.write("second\n");
  expected.update("second\n");
  const repeated = Buffer.from("another record\n");
  for (let i = 0; i < 99_998; i++) {
    byCount.write(repeated);
    expected.update(repeated);
  }
  byCount.write("last\n");
  expected.update("last\n");
  assert.equal(await fallbackDigest(byCount), expected.digest("hex"));

  // 12 × 8 MiB + 4 MiB fit exactly; evict only the one older byte.
  const byBytes = offline();
  const fullFrame = Buffer.alloc(8 * 1024 * 1024, 120);
  const full = createHash("sha256");
  byBytes.write("!");
  for (let i = 0; i < 12; i++) {
    byBytes.write(fullFrame);
    full.update(fullFrame);
  }
  const tail = fullFrame.subarray(0, 4 * 1024 * 1024);
  byBytes.write(tail);
  full.update(tail);
  assert.equal(await fallbackDigest(byBytes), full.digest("hex"));
});

async function collectorFixture(t: TestContext, options: Parameters<typeof createLogServer>[0]) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "collector-limit-"));
  const main = path.join(dir, "main.log"), errors = path.join(dir, "error.log");
  const collector = createLogServer({
    port: 0, listenHost: "127.0.0.1", logFilePath: main, errorLogFilePath: errors,
    ownLogFilePath: path.join(dir, "log.log"), flushIntervalMs: 60_000, ...options,
  });
  const clients = new Set<WebSocket>();
  const signal = AbortSignal.timeout(8_000);
  t.after(async () => {
    for (const client of clients) client.terminate();
    await collector.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function connect() {
    const client = new WebSocket(`ws://127.0.0.1:${collector.getPort()}/logs`);
    clients.add(client);
    client.once("close", () => clients.delete(client));
    await once(client, "open", { signal });
    return client;
  }
  async function expectOverload(client: WebSocket, frame: string) {
    const closed = once(client, "close", { signal });
    client.send(frame);
    const [code] = await closed;
    assert.equal(code, 1013);
  }
  return { collector, main, errors, connect, expectOverload, signal };
}

test("a stalled main write counts exactly once; reconnects cannot enqueue overload frames", async (t) => {
  const first = '{"level":30,"msg":"accepted first"}\n';
  const next = '{"level":30,"msg":"accepted second"}\n';
  const rejected = '{"level":50,"msg":"overloaded"}\n';
  const { collector, main, errors, connect, expectOverload, signal } = await collectorFixture(t, {
    prettyPrint: false, flushThresholdBytes: 1, maxPendingWriteBytes: Buffer.byteLength(first + next),
  });
  const events = new EventEmitter();
  const gate = Promise.withResolvers<void>();
  const open = fs.open;
  t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const file = await open(...args);
    if (args[0] === main) {
      const writev = file.writev.bind(file);
      t.mock.method(file, "writev", async (...writes: Parameters<typeof file.writev>) => {
        events.emit("writing");
        await gate.promise;
        return writev(...writes);
      });
    }
    return file;
  });
  await collector.start();
  try {
    const client = await connect();
    const writing = once(events, "writing", { signal });
    client.send(first);
    await writing;
    client.send(next); // exact fit while writev still owns the first frame
    await expectOverload(client, rejected);
    for (let i = 0; i < 2; i++) await expectOverload(await connect(), rejected);
  } finally {
    gate.resolve();
  }
  await collector.stop();
  assert.equal(await fs.readFile(main, "utf8"), first + next);
  assert.equal(await fs.readFile(errors, "utf8"), "");
});

test("pretty batches are admitted atomically against actual formatted and unflushed bytes", async (t) => {
  const keep = '{"level":30,"time":1,"msg":"retain me"}';
  const reject = '{"time":2}';
  const batch = `${reject}\n${reject}\n`;
  const pretty = createPrettyLogFormatter();
  const limit = Buffer.byteLength(pretty(keep) + pretty(reject) + pretty(reject)) - 1;
  const { collector, main, connect, expectOverload, signal } = await collectorFixture(t, {
    prettyPrint: true, maxPendingWriteBytes: limit,
  });
  await collector.start();
  const client = await connect();
  client.send(`${keep}\n`);
  // By the time the peer processes this ping, the preceding frame was handed off to the writer.
  const pong = once(client, "pong", { signal });
  client.ping();
  await pong;
  await expectOverload(client, batch); // raw fits; the final formatted byte does not
  await collector.stop();
  assert.equal(await fs.readFile(main, "utf8"), pretty(keep));
});

test("a healthy collector persists a complete 8 MiB record without rounding up the frame limit", async (t) => {
  const { collector, main, connect, signal } = await collectorFixture(t, { prettyPrint: false });
  await collector.start();
  const frame = Buffer.alloc(8 * 1024 * 1024, 120);
  frame.write('{"level":30,"msg":"');
  frame.write('"}\n', frame.length - 3);
  const client = await connect();
  const closed = once(client, "close", { signal });
  client.send(frame);
  client.close(1000);
  assert.equal((await closed)[0], 1000);
  await collector.stop();
  assert.ok((await fs.readFile(main)).equals(frame), "the entire record reached disk unchanged");
});
