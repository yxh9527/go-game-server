import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { attachGameProxy } from "../../hall/src/game-proxy";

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
