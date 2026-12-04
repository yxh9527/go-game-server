import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "acorn";
import vm from "node:vm";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { WebSocket, WebSocketServer } from "ws";
import { createMatchStore, createRoomStore } from "../../hall/src/store";
import { proxyToClientWeb, isGameStaticHost, isHallApiPath } from "../../hall/src/static-proxy";
import { attachGameProxy } from "../../hall/src/game-proxy";
import type { HallBootRuntime, HallProxyLogger } from "../../hall/src/boot-types";

async function bootstrap(t: TestContext) {
  const log: unknown[][] = [],
    signals = new Map<string, () => Promise<void>>(),
    exits: number[] = [];
  let runtime!: HallBootRuntime,
    server!: http.Server,
    subscriber!: (raw: unknown) => void,
    failPlayers = true,
    failTables = true,
    closed = 0;
  const rpc = {
    lobby: {
      listMatches: async () => [{ id: 7, state: 1 }],
      listRooms: async () => [{ game_room_config_id: 70, room_type: 19 }],
      listMatchPlayers: async () => {
        if (failPlayers) throw Error("players unavailable");
        return [{ match_id: 7, player_id: 42 }];
      },
      listMatchRooms: async () => {
        if (failTables) throw Error("tables unavailable");
        return [{ match_id: 7, room_id: 700001 }];
      },
    },
    common: {},
    gateway: {},
    bus: {
      subscribe(channel: string, work: (raw: unknown) => void) {
        assert.equal(channel, "match");
        subscriber = work;
      },
    },
  };
  const createApp: typeof import("../../hall/src/create-app").createApp = async (raw) => {
    runtime = raw as HallBootRuntime;
    const app = express();
    app.get("/health", (_req, res) =>
      res.json({ players: runtime.matchStore.getPlayers(7).length }),
    );
    return app;
  };
  let source = stripTypeScriptTypes(
    fs.readFileSync(new URL("../../hall/src/boot.ts", import.meta.url), "utf8"),
    { mode: "strip" },
  );
  const ast = parse(source, { sourceType: "module", ecmaVersion: "latest" });
  for (const node of [...ast.body].reverse())
    if (node.type === "ImportDeclaration" || node === ast.body.at(-1))
      source = source.slice(0, node.start) + source.slice(node.end);
  source = source.replace('import("./create-app")', "loadApp()");
  const context = vm.createContext({
    loadApp: async () => ({ createApp }),
    console: {
      info: (...args: unknown[]) => log.push(args),
      error: (...args: unknown[]) => log.push(args),
    },
    env: { isDev: false },
    loadServiceConfig: () => ({ server_ip: "127.0.0.1", server_port: 11042 }),
    initRpc: async () => rpc,
    closeRpc: async () => {
      closed++;
    },
    createRpcWallet: () => ({}),
    createMatchStore,
    createRoomStore,
    http: {
      createServer(work: http.RequestListener) {
        server = http.createServer(work);
        return {
          listen(_port: number, _host: string, done: () => void) {
            server.listen(0, "127.0.0.1", done);
          },
          close() {
            server.close();
          },
        };
      },
    },
    attachGameProxy,
    isGameStaticHost,
    isHallApiPath,
    proxyToClientWeb,
    process: {
      on: (name: string, work: () => Promise<void>) => signals.set(name, work),
      exit: (code: number) => exits.push(code),
    },
  });
  vm.runInContext(source, context);
  const entry = vm.runInContext("({main,loadSnapshot})", context) as {
    main(): Promise<void>;
    loadSnapshot(runtime: HallBootRuntime): Promise<void>;
  };
  await entry.main();
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return {
    entry,
    runtime,
    log,
    signals,
    exits,
    get closed() {
      return closed;
    },
    get port() {
      return (server.address() as AddressInfo).port;
    },
    subscriber: (raw: unknown) => subscriber(raw),
    enableSnapshots() {
      failPlayers = false;
      failTables = false;
    },
  };
}

test("typed boot retains partial snapshot fallback and the original cache objects and subscription", async (t) => {
  const f = await bootstrap(t),
    matches = f.runtime.matchStore,
    rooms = f.runtime.roomStore;
  assert.equal(matches.getMatch(7)!.state, 1);
  assert.deepEqual(matches.getPlayers(7), []);
  assert.deepEqual(matches.getTables(7), []);
  assert.equal(rooms.list()[0].game_room_config_id, 70);
  assert.ok(f.log.some((values) => values[0] === "load match players skipped"));
  assert.ok(f.log.some((values) => values[0] === "load match rooms skipped"));
  f.enableSnapshots();
  await f.entry.loadSnapshot(f.runtime);
  assert.equal(f.runtime.matchStore, matches);
  assert.equal(f.runtime.roomStore, rooms);
  assert.equal(matches.getPlayer(7, 42)!.player_id, 42);
  f.subscriber(
    JSON.stringify({
      event: "match_snapshot",
      data: { sequence: 4, match: { id: 7, state: 2 }, players: [], tables: [] },
    }),
  );
  assert.equal(matches.getMatch(7)!.state, 2);
  const negative = (runtime: HallBootRuntime) => {
    // @ts-expect-error Resident state uses the actual cache interface.
    runtime.matchStore = 42;
  };
  void negative;
});

test("hall starts serving after snapshot initialization and closes RPC on shutdown", async (t) => {
  const f = await bootstrap(t);
  const response = await fetch("http://127.0.0.1:" + f.port + "/health");
  assert.deepEqual(await response.json(), { players: 0 });
  await f.signals.get("SIGTERM")!();
  assert.equal(f.closed, 1);
  assert.deepEqual(f.exits, [0]);
});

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
