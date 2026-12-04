"use strict";
import type {
  DeploymentConfigurationView,
  DeploymentSettings,
  DeploymentCheck,
  DeploymentHealthBody,
} from "./deployment-types.cts";
import type { StoredDirectoryNode } from "../shared/game-server-routing-types.ts";
const { createRequire }: typeof import("node:module") = require("node:module");
const path: typeof import("node:path") = require("node:path");
// The helper also works outside /Server, where ws must resolve from the app.
const root = path.resolve(process.argv[2] || "/Server");
const appRequire = createRequire(path.join(root, "package.json"));
const WebSocket: typeof import("ws") = appRequire("ws");
const Redis: typeof import("ioredis").default = appRequire("ioredis");
const config: DeploymentConfigurationView = require(path.join(root, "ecosystem.config.cjs"));

async function main(): Promise<void> {
  const source = config.apps.find((app) => app.name === "gogame-hall");
  if (!source) throw Error("hall PM2 configuration missing");
  const env = source.env || {},
    raw = env.GOGAME_CONFIG_JSON || env.GOGAME_SERVICE_CONFIG;
  if (!raw) throw Error("service configuration snapshot missing");
  const settings = JSON.parse(raw) as DeploymentSettings,
    results: DeploymentCheck[] = [];
  async function check(name: string, work: () => unknown | PromiseLike<unknown>): Promise<void> {
    try {
      await work();
      results.push({ name, ok: true });
    } catch (error) {
      results.push({ name, ok: false, error: (error as { message?: unknown }).message });
    }
  }
  async function http(
    name: string,
    url: string | URL,
    validate: (response: Response) => unknown | PromiseLike<unknown>,
  ): Promise<void> {
    await check(name, async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
      if (!response.ok) throw Error("HTTP " + response.status);
      await validate(response);
    });
  }
  const endpoints = settings.public || {};
  await http("public hall", new URL("/health", endpoints.hall_url), async (response) => {
    const body = (await response.json()) as DeploymentHealthBody;
    if (body.data?.env !== "prod" || body.data?.service !== "hall")
      throw Error("unexpected hall service");
  });
  await http("public resources", endpoints.client_url!, async (response) => {
    if (!(await response.text()).includes("__GOGAME_ENDPOINTS__"))
      throw Error("client response adapter missing");
  });
  let redis: import("ioredis").default | undefined;
  try {
    const address = (settings.redis?.host || [])[0],
      target = new URL("redis://" + address);
    redis = new Redis({
      host: target.hostname,
      port: Number(target.port || 6379),
      username: settings.redis!.user || undefined,
      password: settings.redis!.pwd || undefined,
      retryStrategy: null,
      maxRetriesPerRequest: 0,
      connectTimeout: 5000,
      lazyConnect: true,
    });
    redis.on("error", () => {});
    await redis.connect();
    const registered = Object.values(await redis.hgetall("gogame:game-server-registry:v2")).map(
      (raw) => JSON.parse(raw) as StoredDirectoryNode,
    );
    const active: StoredDirectoryNode[] = [];
    for (const node of registered)
      if (node.ready && node.token === (await redis.get("gogame:game-server-instance:" + node.id)))
        active.push(node);
    if (!active.length) throw Error("no live game-server directory members");
    const activeIds = new Set(active.map((node) => node.id));
    const missing = settings.game_servers?.filter(({ id }) => !activeIds.has(id)) ?? [];
    if (missing.length)
      throw Error(
        "configured game servers missing from live directory: " +
          missing.map(({ id }) => id).join(", "),
      );
    for (const node of active) {
      for (const [name, url] of [
        [node.id, node.public_ws_url],
        [node.id + " hundred", node.public_hundred_ws_url],
      ]) {
        await check(
          "public WS " + name,
          () =>
            new Promise<void>((resolve, reject) => {
              const socket = new WebSocket(url!),
                timer = setTimeout(() => finish(Error("WS timeout")), 5000);
              let done = false;
              function finish(error?: unknown) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                socket.terminate();
                error ? reject(error) : resolve();
              }
              socket.once("error", (error) => finish(error));
              socket.once("unexpected-response", (_req, res) =>
                finish(Error("WS HTTP " + res.statusCode)),
              );
              socket.once("open", () => {
                const frame = Buffer.alloc(8);
                frame[0] = 0xc0;
                frame[1] = 0x80;
                frame.writeInt16BE(1001, 2);
                socket.send(frame);
              });
              socket.on("message", (raw) => {
                const frame = Buffer.from(raw as Buffer);
                if (frame.length >= 8 && frame[0] === 0xc0 && frame.readInt16BE(2) === 1204)
                  finish();
              });
            }),
        );
      }
    }
    results.push({
      name: "Redis live membership",
      ok: true,
      instances: active.map((node) => ({
        id: node.id,
        draining: Boolean(node.draining),
        tables: node.tables,
        matches: node.matches,
      })),
    });
  } catch (error) {
    results.push({
      name: "Redis live membership",
      ok: false,
      error: (error as { message?: unknown }).message,
    });
  } finally {
    redis?.disconnect();
  }
  console.log(
    JSON.stringify(
      {
        at: new Date().toISOString(),
        checks: results,
        passed: results.every((result) => result.ok),
        scope:
          "Read-only health, directory and public WS heartbeat; no player or financial operations.",
      },
      null,
      2,
    ),
  );
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}
if (require.main === module)
  main().catch((error: unknown) => {
    console.error((error as { message?: unknown }).message);
    process.exitCode = 1;
  });
