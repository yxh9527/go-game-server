import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function runCommand(command, args = [], options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 256,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = String(result.stderr || "").trim();
    const stdout = String(result.stdout || "").trim();
    const detail = stderr || stdout || "no output";
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}: ${detail}`);
  }
  return result.stdout;
}

export async function runMain(main, label = "Command failed") {
  try {
    await main();
  } catch (error) {
    console.error(`${label}: ${error?.stack || error}`);
    process.exit(1);
  }
}

export function resolvePython() {
  for (const [command, prefixArgs] of [["python3", []], ["python", []], ["py", ["-3"]]]) {
    const probe = spawnSync(command, [...prefixArgs, "--version"], { encoding: "utf8" });
    if (!probe.error && probe.status === 0) return { command, prefixArgs };
  }
  throw new Error("Python 3 was not found on PATH");
}

// Drops runtime-created layer/canvas nodes that are meaningless outside the
// live page. The saved HTML is for reference, not for execution.
export function sanitizeHtmlDocument(html) {
  return String(html)
    .replace(/<canvas\b[^>]*(?:id|class)="[^"]*layaCanvas[^"]*"[^>]*>[\s\S]*?<\/canvas>/gi, "")
    .replace(/<canvas\b[^>]*style="[^"]*left:\s*-10000px[^"]*"[^>]*>[\s\S]*?<\/canvas>/gi, "")
    .replace(/<div\b[^>]*(?:id|class)="[^"]*layaContainer[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "");
}
