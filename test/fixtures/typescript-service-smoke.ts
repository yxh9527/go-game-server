import { spawn } from "node:child_process";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import WebSocket, { type RawData } from "ws";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec";
import type { ServiceConfig } from "../../shared/types";

const root = fileURLToPath(new URL("../../", import.meta.url)),
  children: ReturnType<typeof spawn>[] = [];
const logs: string[] = [];
async function port(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const value = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return value;
}
try {
  const [game, gameWs, hall, match, client] = await Promise.all([
    port(),
    port(),
    port(),
    port(),
    port(),
  ]);
  const publicEndpoints = {
    hall_url: `http://127.0.0.1:${hall}`,
    client_url: `http://localhost:${client}`,
    game_ws_url: `ws://127.0.0.1:${gameWs}`,
    hundred_ws_url: `ws://127.0.0.1:${gameWs}/hundred`,
  };
  for (const [service, listen] of [
    ["game-server", game],
    ["match", match],
    ["client-web", client],
    ["hall", hall],
  ] as const) {
    const config: ServiceConfig = {
      env: "dev",
      server_ip: "127.0.0.1",
      server_port: listen,
      game_ws_port: gameWs,
      client_web_port: client,
      client_web_workers: 1,
      game_http_server: `127.0.0.1:${game}`,
      game_server: `127.0.0.1:${gameWs}`,
      hundred_server: `127.0.0.1:${gameWs}`,
      match_server: `127.0.0.1:${match}`,
      wallet: { mode: "local", local_balance: 1000000 },
      public: publicEndpoints,
      tournament_scheduler: false,
    };
    const args = ["--import", "tsx", path.join(root, service, "src/boot.ts")];
    const child = spawn(process.execPath, args, {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: "development",
        GOGAME_ENV: "dev",
        IS_DEV: "1",
        GOGAME_SERVICE_CONFIG: JSON.stringify(config),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    child.stdout?.on("data", (chunk) => logs.push(service + ": " + chunk));
    child.stderr?.on("data", (chunk) => logs.push(service + ": " + chunk));
  }
  for (const [name, url] of [
    ["game-server", `http://127.0.0.1:${game}/`],
    ["match", `http://127.0.0.1:${match}/health`],
    ["client", publicEndpoints.client_url],
    ["hall", `http://127.0.0.1:${hall}/health`],
  ]) {
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const body = await response.text();
          if (
            name === "client"
              ? body.includes("__GOGAME_ENDPOINTS__")
              : JSON.parse(body).data?.service === name
          ) {
            ready = true;
            break;
          }
        }
      } catch {}
      if (children.some((child) => child.exitCode != null))
        throw Error("TypeScript service exited: " + logs.slice(-15).join("\n"));
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, "TypeScript service not ready " + name + " " + logs.slice(-10).join("\n"));
  }
  async function exchange(url: string, message: string | Buffer): Promise<[RawData, boolean]> {
    const socket = new WebSocket(url);
    socket.once("open", () => socket.send(message));
    try {
      const [raw, binary] = await once(socket, "message", { signal: AbortSignal.timeout(3000) });
      return [raw, binary];
    } finally {
      // ws emits an error if a timeout cancels a pending handshake.
      if (socket.readyState === WebSocket.CONNECTING) socket.once("error", () => {});
      socket.close();
    }
  }
  for (const url of [publicEndpoints.game_ws_url, publicEndpoints.hundred_ws_url]) {
    const [raw, binary] = await exchange(url, encodeFrame(1200));
    assert.equal(binary, true);
    assert.equal(decodeFrame(raw)?.msgid, 1200);
  }
  const [raw, binary] = await exchange(
    publicEndpoints.hundred_ws_url + "/main",
    JSON.stringify({ type: "room-pool", action: "list", userId: 0 }),
  );
  assert.equal(binary, false);
  const response = JSON.parse(raw.toString());
  assert.equal(response.type, "room-pool-result");
  assert.equal(response.code, 401);
  if (process.argv.includes("--browser")) {
    const args = ["--import", "tsx", "test/browser/check-scratch-reentry.ts"];
    const browser = spawn(process.execPath, args, {
      cwd: root,
      windowsHide: true,
      stdio: "inherit",
      env: {
        ...process.env,
        GOGAME_BROWSER_HALL_URL: publicEndpoints.hall_url,
        GOGAME_BROWSER_UID: "88862414",
      },
    });
    const code = await new Promise<number | null>((resolve) => browser.once("exit", resolve));
    assert.equal(code, 0, "typed-service browser entry failed");
  }
  console.log(
    "PASS_TYPESCRIPT_SERVICES",
    JSON.stringify({
      services: 4,
      isolatedPorts: true,
      game,
      gameWs,
      hall,
      match,
      client,
      browser: process.argv.includes("--browser"),
    }),
  );
} catch (error) {
  console.error(logs.slice(-20).join("\n"));
  throw error;
} finally {
  for (const child of children) if (child.exitCode == null) child.kill();
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode != null) return resolve();
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            resolve();
          }, 5000);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        }),
    ),
  );
}
