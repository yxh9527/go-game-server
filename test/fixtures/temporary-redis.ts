import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";

// A fresh loopback-only Redis per test; never connects to configured business
// Redis, never FLUSHDBs existing data, and never installs a system service.
export async function temporaryRedis(t) {
  const local = fileURLToPath(new URL("../../.tmp-redis-test/redis-server.exe", import.meta.url));
  const binary =
    process.env.GOGAME_TEST_REDIS_SERVER || (existsSync(local) ? local : "redis-server");
  const listener = net.createServer();
  await new Promise<any>((resolve: (value?: any) => void) =>
    listener.listen(0, "127.0.0.1", resolve),
  );
  const port = (listener.address() as import("node:net").AddressInfo).port;
  await new Promise<any>((resolve: (value?: any) => void) => listener.close(resolve));
  const dir = await mkdtemp(path.join(os.tmpdir(), "gogame-redis-"));
  const child = spawn(
    binary,
    [
      "--bind",
      "127.0.0.1",
      "--port",
      String(port),
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      dir,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let log = "",
    failure;
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  child.on("error", (error) => (failure = error));
  const redis = new Redis({
    host: "127.0.0.1",
    port,
    lazyConnect: true,
    retryStrategy: null,
    maxRetriesPerRequest: 0,
    enableReadyCheck: false,
    connectTimeout: 1000,
  });
  redis.on("error", () => {});
  t.after(async () => {
    redis.disconnect();
    if (child.exitCode == null) child.kill();
    await new Promise<any>((resolve: (value?: any) => void) =>
      child.exitCode != null || failure ? resolve() : child.once("exit", resolve),
    );
    await rm(dir, { recursive: true, force: true });
  });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (failure?.code === "ENOENT") {
      t.skip("Redis test binary unavailable; set GOGAME_TEST_REDIS_SERVER");
      return null;
    }
    if (failure || child.exitCode != null)
      throw new Error("Temporary Redis failed: " + (failure?.message || log));
    try {
      await redis.connect();
      await redis.ping();
      return redis;
    } catch {
      redis.disconnect();
      await new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, 50));
    }
  }
  throw new Error("Temporary Redis did not start: " + log);
}
