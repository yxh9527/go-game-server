import { spawn } from "node:child_process";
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

const children: ReturnType<typeof spawn>[] = [];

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

for (const { name, args, color } of processes) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, GOGAME_ENV: "dev", IS_DEV: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (data: unknown) => prefix(name, color, data, process.stdout));
  child.stderr.on("data", (data: unknown) => prefix(name, color, data, process.stderr));
  child.on("exit", (code) => {
    process.stdout.write(`[${name}] exit ${code}\n`);
  });
  children.push(child);
}

function shutdown(): never {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
  process.exit(0);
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
