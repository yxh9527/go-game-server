import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { WebSocketServer } from "ws";
import { temporaryRedis } from "../fixtures/temporary-redis";
import { createGameServerDirectory } from "../../shared/game-server-routing";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec";

test("deployment CLI validates real HTTP/Redis/WS routes, detects redirects and does not send player or financial requests", async (t) => {
  const redis = await temporaryRedis(t);
  if (!redis) return;
  const root = fileURLToPath(new URL("../../", import.meta.url)),
    temporary = await fs.mkdtemp(path.join(root, ".tmp-validator-"));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  let redirect = false;
  const requests = [],
    frames = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (redirect) {
      res.writeHead(302, { Location: "/redirected" });
      res.end();
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      req.url === "/health"
        ? JSON.stringify({ data: { service: "hall", env: "prod" } })
        : "<html><script>window.__GOGAME_ENDPOINTS__={}</script></html>",
    );
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket) =>
    socket.on("message", (raw) => {
      const frame = decodeFrame(raw);
      frames.push(frame);
      if (frame?.msgid === 1001) socket.send(encodeFrame(1204));
    }),
  );
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  t.after(() => {
    for (const socket of wss.clients) socket.terminate();
    server.closeAllConnections();
    return new Promise<any>((resolve: (value?: any) => void) => server.close(resolve));
  });
  const address = "127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port,
    node = {
      id: "primary",
      slot: 0,
      address,
      public_ws_url: "ws://" + address,
      public_hundred_ws_url: "ws://" + address + "/hundred",
    };
  const settings = {
    game_server_primary_id: "primary",
    game_servers: [node, { ...node, id: "fourth", slot: 3 }],
    public: { hall_url: "http://" + address },
    redis: { host: ["127.0.0.1:" + redis.options.port] },
    data_center_token: "private-storage-secret",
  };
  await redis.set("gogame:game-server-instance:primary", "private-owner");
  await createGameServerDirectory(redis as any, settings).register(node as any, "private-owner", {
    ready: true,
  });
  await redis.set("gogame:game-server-instance:fourth", "private-fourth-owner");
  await createGameServerDirectory(redis as any, settings).register(
    settings.game_servers[1] as any,
    "private-fourth-owner",
    { ready: true },
  );
  await fs.writeFile(path.join(temporary, "package.json"), "{}");
  await fs.writeFile(
    path.join(temporary, "ecosystem.config.cjs"),
    "module.exports=" +
      JSON.stringify({
        apps: [{ name: "gogame-hall", env: { GOGAME_SERVICE_CONFIG: JSON.stringify(settings) } }],
      }),
  );
  const run = () =>
    new Promise<any>((resolve: (value?: any) => void, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(root, "docker/validate-deployment.ts"), temporary],
        { windowsHide: true },
      );
      let output = "",
        stderr = "";
      child.stdout.on("data", (data) => (output += data));
      child.stderr.on("data", (data) => (stderr += data));
      child.on("error", reject);
      child.on("exit", (code) => {
        try {
          resolve({ code, output, report: JSON.parse(output) });
        } catch {
          reject(Error(stderr || output));
        }
      });
    });
  const good = await run();
  assert.equal(good.code, 0);
  assert.equal(good.report.passed, true);
  assert.deepEqual(requests, ["/health", "/index.html"]);
  assert.equal(good.report.checks.filter((check) => check.name.startsWith("public WS")).length, 4);
  assert.ok(!good.output.includes("private-"));
  assert.ok(frames.every((frame) => frame.msgid === 1001 && frame.payload === null));
  await redis.del("gogame:game-server-instance:fourth");
  const missing = await run();
  assert.equal(missing.code, 1);
  assert.equal(missing.report.passed, false);
  assert.match(
    missing.report.checks.find((check) => check.name === "Redis live membership").error,
    /fourth/,
  );
  redirect = true;
  const bad = await run();
  assert.equal(bad.code, 1);
  assert.equal(bad.report.passed, false);
  assert.ok(!requests.includes("/redirected"));
});
