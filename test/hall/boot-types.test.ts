import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { proxyToClientWeb } from "../../hall/src/static-proxy";
import { attachGameProxy } from "../../hall/src/game-proxy";
import type { HallProxyLogger } from "../../hall/src/types";

async function listen(t: TestContext, work: http.RequestListener) {
  const server = http.createServer(work);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { server, port: (server.address() as AddressInfo).port };
}

test("typed static proxy preserves streamed method, encoded path, original headers and upstream response", async (t) => {
  const requests: {
    method: string | undefined;
    url: string | undefined;
    headers: http.IncomingHttpHeaders;
    body: string;
  }[] = [];
  const target = await listen(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.writeHead(206, { "content-type": "application/json", "x-upstream": "original" });
    res.end(JSON.stringify({ ok: true }));
  });
  const logger: HallProxyLogger = { error: () => assert.fail("successful proxy logged a failure") };
  const hall = await listen(t, (req, res) =>
    proxyToClientWeb(req, res, "127.0.0.1:" + target.port, logger),
  );
  const response = await fetch("http://127.0.0.1:" + hall.port + "/asset%20name?value=a%2Bb", {
    method: "POST",
    headers: { authorization: "original-token", "content-type": "text/plain" },
    body: "original body",
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("x-upstream"), "original");
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].url, "/asset%20name?value=a%2Bb");
  assert.equal(requests[0].headers.host, "127.0.0.1:" + target.port);
  assert.equal(requests[0].headers.authorization, "original-token");
  assert.equal(requests[0].body, "original body");
});

test("typed static proxy retains a single logged unavailable response when upstream connection fails", async (t) => {
  const target = await listen(t, (_req, res) => res.end("unused"));
  await new Promise<void>((resolve) => target.server.close(() => resolve()));
  const errors: unknown[][] = [];
  const hall = await listen(t, (req, res) =>
    proxyToClientWeb(req, res, "127.0.0.1:" + target.port, {
      error: (...args) => errors.push(args),
    }),
  );
  const response = await fetch("http://127.0.0.1:" + hall.port + "/asset");
  assert.equal(response.status, 502);
  assert.equal(await response.text(), "game static site unavailable");
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], "[hall] client-web proxy");
});

test("typed websocket proxy flushes queued text and binary frames in order and preserves the client close reason", async (t) => {
  const target = await listen(t, (_req, res) => res.end("unused")),
    hall = await listen(t, (_req, res) => res.end("unused"));
  const upstream = new WebSocketServer({ noServer: true }),
    proxy = attachGameProxy(hall.server, "127.0.0.1:" + target.port, { info() {}, error() {} });
  let release!: () => void, arrived!: () => void, queued!: () => void;
  const accepted = new Promise<void>((resolve) => (arrived = resolve)),
    buffered = new Promise<void>((resolve) => (queued = resolve));
  target.server.on("upgrade", (req, socket, head) => {
    release = () =>
      upstream.handleUpgrade(req, socket, head, (peer) => upstream.emit("connection", peer, req));
    arrived();
  });
  proxy.on("connection", (peer) => {
    let count = 0;
    peer.on("message", () => {
      if (++count === 2) queued();
    });
  });
  const received: { text: string; binary: boolean }[] = [];
  let closed!: () => void;
  const upstreamClosed = new Promise<void>((resolve) => (closed = resolve));
  upstream.on("connection", (peer) => {
    peer.on("message", (data, binary) => {
      received.push({ text: data.toString(), binary });
      peer.send(data, { binary });
    });
    peer.on("close", (code, reason) => {
      assert.equal(code, 4001);
      assert.equal(reason.toString(), "original close");
      closed();
    });
  });
  const client = new WebSocket("ws://127.0.0.1:" + hall.port);
  t.after(() => {
    client.terminate();
    for (const peer of proxy.clients) peer.terminate();
    for (const peer of upstream.clients) peer.terminate();
    proxy.close();
    upstream.close();
  });
  await new Promise<void>((resolve, reject) => {
    client.once("open", resolve);
    client.once("error", reject);
  });
  await accepted;
  const echoes: string[] = [];
  const echoed = new Promise<void>((resolve) =>
    client.on("message", (data) => {
      echoes.push(data.toString());
      if (echoes.length === 2) resolve();
    }),
  );
  client.send("text frame");
  client.send(Buffer.from("binary frame"));
  await buffered;
  release();
  await echoed;
  assert.deepEqual(received, [
    { text: "text frame", binary: false },
    { text: "binary frame", binary: true },
  ]);
  assert.deepEqual(echoes, ["text frame", "binary frame"]);
  client.close(4001, "original close");
  await upstreamClosed;
});
