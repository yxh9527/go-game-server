import type { GameRuntime } from "../../shared/types.ts";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import os from "node:os";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import WebSocket, { WebSocketServer } from "ws";
import { createHandler } from "../../game-server/src/create-handler.ts";
import { createRegistry, findConfig } from "../../game-server/src/registry.ts";
import { seedRooms } from "../../cache/rpc/seed.ts";
import { encodeFrame, decodeFrame } from "../../game-server/src/codec.ts";
import { SEND, PUSH } from "../../game-server/src/messages.ts";

// Isolated local benchmark: real processes/handlers/WS frames, dev identity and
// wallet only. It never reads production config or contacts business services.
if (process.argv.includes("--worker")) {
  const errors = [],
    runtime: GameRuntime = {
      env: "dev",
      hotVersion: "load-baseline",
      config: {},
      registry: createRegistry(),
      configs: seedRooms(),
      findConfig,
      gateway: { validateToken: async () => true, getLoginData: async () => ({ agentId: 17 }) },
      wallet: { load: async (session) => (session.wallet = 10000), persist: async () => {} },
      log: {
        info() {},
        error(...args) {
          errors.push(String(args));
        },
      },
    };
  const handler = await createHandler(runtime),
    cfg = runtime.configs.find((row) => row.room_type === 19 && Number(row.play_mode) === 0);
  let allocation;
  await handler.onMessage(
    { readyState: 1, send: (raw) => (allocation = JSON.parse(raw)) },
    Buffer.from(
      JSON.stringify({
        type: "room-pool",
        action: "allocate",
        userId: 10001,
        token: "isolated",
        roomType: 19,
        gameRoomConfigId: cfg.game_room_config_id,
      }),
    ),
  );
  if (allocation.code !== 200) throw Error(JSON.stringify(allocation));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", (socket) => {
    socket.on("message", (raw) =>
      handler.onMessage(socket, raw).catch((error) => errors.push(error.message)),
    );
    socket.on("close", () => handler.onClose(socket).catch((error) => errors.push(error.message)));
  });
  await new Promise<any>((resolve: (value?: any) => void) => server.once("listening", resolve));
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let cpu = process.cpuUsage(),
    started = performance.now();
  const timer = setInterval(
    () => Promise.resolve(handler.tick()).catch((error) => errors.push(error.message)),
    1000,
  );
  process.on("message", (command) => {
    if (command === "reset") {
      delay.reset();
      cpu = process.cpuUsage();
      started = performance.now();
      process.send({ reset: true });
    }
    if (command === "stats")
      process.send({
        stats: {
          pid: process.pid,
          tables: runtime.registry.tables.size,
          connections: runtime.registry.sessions.size,
          cpu: process.cpuUsage(cpu),
          elapsedMs: performance.now() - started,
          rssBytes: process.memoryUsage().rss,
          eventLoopP99Ms: delay.percentile(99) / 1e6,
          errors: errors.slice(0, 10),
        },
      });
    if (command === "stop") {
      clearInterval(timer);
      for (const socket of server.clients) socket.terminate();
      server.close(() => process.exit(0));
    }
  });
  process.send({
    ready: true,
    port: (server.address() as import("node:net").AddressInfo).port,
    roomId: allocation.data.roomId,
  });
} else {
  const options = Object.fromEntries(
    process.argv.slice(2).map((arg) => arg.replace(/^--/, "").split("=")),
  );
  const instances = Number(options.instances || 2),
    clients = Number(options.clients || 128),
    seconds = Number(options.seconds || 5);
  if (
    !Number.isInteger(instances) ||
    instances < 1 ||
    instances > 16 ||
    !Number.isInteger(clients) ||
    clients < instances ||
    clients > 10000 ||
    seconds < 1 ||
    seconds > 3600
  )
    throw Error("Use --instances=1..16 --clients=128 --seconds=5 --output=path.json");
  const children = [],
    sockets = [];
  const receive = (child, key) =>
    new Promise<any>((resolve: (value?: any) => void, reject) => {
      const timer = setTimeout(() => finish(new Error("worker timeout " + key)), 15000);
      function finish(error, value?: any) {
        clearTimeout(timer);
        child.off("message", listener);
        child.off("exit", exited);
        error ? reject(error) : resolve(value);
      }
      function listener(message) {
        if (message[key]) finish(null, message);
      }
      function exited(code) {
        finish(new Error("worker exited " + code));
      }
      child.on("message", listener);
      child.once("exit", exited);
    });
  const request = (socket, id, payload, expected) =>
    new Promise<any>((resolve: (value?: any) => void, reject) => {
      const timer = setTimeout(() => done(new Error("WS response timeout " + expected)), 5000);
      function done(error, value?: any) {
        clearTimeout(timer);
        socket.off("message", listener);
        error ? reject(error) : resolve(value);
      }
      function listener(raw) {
        const frame = decodeFrame(raw);
        if (frame?.msgid === expected) done(null, frame.payload);
      }
      socket.on("message", listener);
      socket.send(encodeFrame(id, payload));
    });
  try {
    const nodes = await Promise.all(
      Array.from({ length: instances }, async () => {
        const child = fork(fileURLToPath(import.meta.url), ["--worker"], {
          windowsHide: true,
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        children.push(child);
        return { child, ...(await receive(child, "ready")) };
      }),
    );
    await Promise.all(
      Array.from({ length: clients }, async (_, index) => {
        const node = nodes[index % nodes.length],
          socket = new WebSocket("ws://127.0.0.1:" + node.port);
        sockets.push(socket);
        await new Promise<any>((resolve: (value?: any) => void, reject) => {
          socket.once("open", resolve);
          socket.once("error", reject);
        });
        const result = await request(
          socket,
          SEND.ROOM_LOGIN,
          { userId: 10001 + index, userToken: "isolated", roomId: node.roomId },
          PUSH.ROOM_LOGIN,
        );
        if (result.opType !== 0) throw Error("login rejected");
        await request(
          socket,
          SEND.SEND_JOIN_ROOM,
          { roomId: node.roomId, roomType: 19 },
          PUSH.ROOM_TYPE_RESULT,
        );
      }),
    );
    for (const node of nodes) {
      const ready = receive(node.child, "reset");
      node.child.send("reset");
      await ready;
    }
    const samples = [],
      deadline = performance.now() + seconds * 1000,
      started = performance.now();
    let completed = 0,
      failed = 0;
    await Promise.all(
      sockets.map(async (socket) => {
        while (performance.now() < deadline) {
          const before = performance.now();
          try {
            await request(socket, SEND.ROOM_PING, undefined, PUSH.ROOM_PING);
            completed++;
            if (samples.length < 1000000) samples.push(performance.now() - before);
          } catch {
            failed++;
            break;
          }
        }
      }),
    );
    const elapsed = performance.now() - started,
      stats = [];
    for (const node of nodes) {
      const response = receive(node.child, "stats");
      node.child.send("stats");
      stats.push((await response).stats);
    }
    samples.sort((a, b) => a - b);
    const percentile = (p) =>
      samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] || 0;
    const result = {
      at: new Date().toISOString(),
      kind: "isolated-dev-transport-baseline",
      node: process.version,
      platform: process.platform,
      cpu: os.cpus()[0]?.model,
      logicalCpus: os.cpus().length,
      instances,
      clients,
      seconds,
      completed,
      failed,
      elapsedMs: elapsed,
      qps: completed / (elapsed / 1000),
      latencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
      workers: stats,
      limitations: [
        "Loopback only; dev authentication/wallet.",
        "Observers and heartbeat frames; no funded betting/settlement.",
        "Does not measure real online-player capacity, nginx, Redis, data-center or lottery latency.",
      ],
    };
    if (options.output)
      await fs.writeFile(options.output, JSON.stringify(result, null, 2) + "\n", "utf8");
    console.log(JSON.stringify(result, null, 2));
    if (failed || stats.some((row) => row.errors.length)) process.exitCode = 1;
  } finally {
    for (const socket of sockets) socket.terminate();
    await Promise.all(
      children.map(
        (child) =>
          new Promise<any>((resolve: (value?: any) => void) => {
            if (child.exitCode != null) return resolve();
            const timer = setTimeout(() => child.kill(), 3000);
            child.once("exit", () => {
              clearTimeout(timer);
              resolve();
            });
            child.send("stop");
          }),
      ),
    );
  }
}
