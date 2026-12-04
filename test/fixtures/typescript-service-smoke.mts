import { spawn } from "node:child_process";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import type { ServiceConfig } from "../../shared/types.ts";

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
  const game = await port(),
    hall = await port(),
    match = await port(),
    client = await port();
  const publicEndpoints = {
    hall_url: `http://127.0.0.1:${hall}`,
    client_url: `http://localhost:${client}`,
    game_ws_url: `ws://127.0.0.1:${game}`,
    hundred_ws_url: `ws://127.0.0.1:${game}/hundred`,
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
      client_web_port: client,
      client_web_workers: 1,
      game_server: `127.0.0.1:${game}`,
      hundred_server: `127.0.0.1:${game}`,
      match_server: `127.0.0.1:${match}`,
      wallet: { mode: "local", local_balance: 1000000 },
      public: publicEndpoints,
      tournament_scheduler: false,
    };
    const child = spawn(process.execPath, [path.join(root, service, "src/boot.ts")], {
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
    ["game", `http://127.0.0.1:${game}/`],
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
              : JSON.parse(body).data?.hotVersion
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
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(publicEndpoints.game_ws_url),
      timer = setTimeout(() => {
        socket.terminate();
        reject(Error("typed WS ping timed out"));
      }, 3000);
    socket.once("open", () => socket.send(encodeFrame(1200)));
    socket.once("error", reject);
    socket.once("message", (raw) => {
      clearTimeout(timer);
      socket.close();
      assert.equal(decodeFrame(raw).msgid, 1200);
      resolve();
    });
  });
  if (process.argv.includes("--browser")) {
    const browser = spawn(process.execPath, ["test/browser/check-scratch-reentry.mts"], {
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
