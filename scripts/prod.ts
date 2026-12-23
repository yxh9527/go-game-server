import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(filename), "..");
const services = ["hall", "game-server", "match", "client-web", "logServer", "slots"];
const [service, ...args] = process.argv.slice(2);
if (!service || !services.includes(service))
  throw new Error(
    `Usage: node ${path.relative(root, filename)} ${services.join("|")} [--config path]`,
  );
const entry = path.join(root, service!, "src", "boot.ts");
const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], {
  cwd: root,
  env: { ...process.env, NODE_ENV: "production", GOGAME_ENV: "prod", IS_DEV: "0" },
  stdio: "inherit",
  windowsHide: true,
});
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal as NodeJS.Signals));
