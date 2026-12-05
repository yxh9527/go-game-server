import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadServiceConfig } from "../shared/rpc/env";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicConfig =
  loadServiceConfig("hall", { environment: { GOGAME_ENV: "dev", IS_DEV: "1" } }).public || {};

const serviceArgs = ["--watch", "--watch-preserve-output", "--import", "tsx"];
const processes = [
  { name: "match", args: [...serviceArgs, "match/src/boot.ts"], color: "36" },
  { name: "game-server", args: [...serviceArgs, "game-server/src/boot.ts"], color: "33" },
  { name: "client-web", args: [...serviceArgs, "client-web/src/boot.ts"], color: "35" },
  { name: "hall", args: [...serviceArgs, "hall/src/boot.ts"], color: "32" },
  {
    name: "tsc",
    args: [
      createRequire(import.meta.url).resolve("typescript/bin/tsc"),
      "--noEmit",
      "--watch",
      "--preserveWatchOutput",
    ],
    color: "90",
  },
];

function ensureLocalHosts(): void {
  const hostsPath =
    process.platform === "win32"
      ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "drivers", "etc", "hosts")
      : "/etc/hosts";
  const needed = ["lobby.localhost", "www.localhost"];
  try {
    const current = fs.readFileSync(hostsPath, "utf8");
    const missing = needed.filter(
      (name) =>
        !current.split(/\r?\n/).some((line) => line.includes(name) && !line.trim().startsWith("#")),
    );
    if (!missing.length) {
      return;
    }
    fs.appendFileSync(hostsPath, `\n${missing.map((name) => `127.0.0.1 ${name}`).join("\n")}\n`);
    console.log(`已写入 hosts: ${missing.join(", ")}`);
  } catch {
    console.log("请把下面两行加进 hosts（Windows 需要管理员）：");
    console.log("  127.0.0.1 lobby.localhost");
    console.log("  127.0.0.1 www.localhost");
  }
}

if (!publicConfig.hall_url || !publicConfig.client_url) ensureLocalHosts();

let stopping = false;

function prefix(
  name: string,
  color: string,
  chunk: unknown,
  stream: Pick<NodeJS.WritableStream, "write">,
): void {
  const text = String(chunk);
  for (const line of text.split(/\r?\n/)) {
    if (line.length) {
      stream.write(`\x1b[${color}m[${name}]\x1b[0m ${line}\n`);
    }
  }
}

function launch(name: string, args: string[], color: string, ipc = false) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, GOGAME_ENV: "dev", IS_DEV: "1", ...(ipc && { GOGAME_DEV_COLLECTOR: "1" }) },
    // The launcher signals the collector only after producers finish; terminal Ctrl-C must not race it.
    detached: ipc && process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc" as const] : [])],
  });
  child.stdout!.on("data", (data: unknown) => prefix(name, color, data, process.stdout));
  child.stderr!.on("data", (data: unknown) => prefix(name, color, data, process.stderr));
  child.on("exit", (code) => {
    process.stdout.write(`[${name}] exit ${code}\n`);
  });
  return child;
}

const collector = launch("logServer", ["--import", "tsx", "logServer/src/boot.ts"], "34", true);
const children: ChildProcess[] = [];
collector.once("message", (message) => {
  if (message !== "ready" || stopping) return;
  for (const { name, args, color } of processes) children.push(launch(name, args, color));
});
collector.once("exit", (code) => {
  if (!stopping && !children.length) process.exitCode = code || 1;
});

function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  child.once("exit", () => resolve());
  if (child.connected) child.disconnect(); // Cooperative shutdown, including on Windows.
  else child.kill();
  return promise;
}

async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await Promise.all(children.map(terminate));
  await terminate(collector);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

console.log("dev 模式（内存，不连 data-center / MySQL / Redis）");
console.log("浏览器打开：");
console.log(
  `  大厅 ${publicConfig.hall_url || "http://lobby.localhost:11042"}/21/0?userId=10001&userToken=dev&openId=10001&v=2.0.1279`,
);
console.log(`  游戏静态站 ${publicConfig.client_url || "http://localhost:4000"}/`);
console.log("进德州：大厅里点「德州」");
