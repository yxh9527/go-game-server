import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDir, resolvePython, runCommand, runMain, sanitizeHtmlDocument } from "../../shared/cli-utils.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const usage = "Usage: bun ./.codex/skills/slots-export/scripts/export_pg_shell_tab.mjs <output-dir> [--session NAME] [--concurrency N]";

await runMain(async () => {
  const args = process.argv.slice(2);
  const outputDir = args.find(arg => !arg.startsWith("--") && !/^\d+$/.test(arg));
  if (!outputDir) throw new Error(usage);

  const session = valueOf(args, "--session");
  const concurrency = valueOf(args, "--concurrency");
  const target = path.resolve(outputDir);
  ensureDir(target);

  const sessionArgs = session ? [`-s=${session}`] : [];
  const collectScript = path.join(scriptDir, "collect_shell_urls.js");
  const inventoryPath = path.join(target, "shell-urls.json");

  // The page writes its payloads into CacheStorage, so the Network panel and performance
  // timeline can both under-report. Enumerate through the game's own resolver instead.
  const raw = runCommand("playwright-cli", [...sessionArgs, "--raw", "run-code", "--filename", collectScript]);
  const inventory = JSON.parse(raw);
  writeFileSync(inventoryPath, `${JSON.stringify(inventory, null, 2)}\n`, "utf8");

  try {
    const html = runCommand("playwright-cli", [...sessionArgs, "--raw", "eval", "document.documentElement.outerHTML"]);
    writeFileSync(path.join(target, "game.html"), sanitizeHtmlDocument(html), "utf8");
  } catch {
    // The DOM is reference material; losing it must not invalidate a complete URL inventory.
  }

  console.error(`enumerated ${inventory.counts.urls} URLs across ${inventory.counts.modules} modules (locale: ${inventory.locale})`);
  if (inventory.counts.errors) console.error(`resolver errors: ${inventory.counts.errors}`);

  const python = resolvePython();
  const downloadArgs = [
    ...python.prefixArgs,
    path.join(scriptDir, "download_resolved_urls.py"),
    inventoryPath,
    path.join(target, "files"),
  ];
  if (concurrency) downloadArgs.push("--concurrency", concurrency);
  // Exit 1 means the download finished but the summary reports something to review (other-locale
  // 404s are already classified, so this is only construction errors or cache gaps). Exit 2 is a
  // real failure: no inventory at all.
  const download = spawnSync(python.command, downloadArgs, { stdio: "inherit" });
  if (download.error) throw download.error;
  if (download.status !== 0 && download.status !== 1) {
    throw new Error(`download_resolved_urls.py exited with ${download.status}`);
  }

  console.error(`inventory: ${inventoryPath}`);
  console.error(`summary:   ${path.join(target, "download-summary.json")}`);
}, "PG shell export failed");

function valueOf(args, flag) {
  const index = args.indexOf(flag);
  return index === -1 ? null : args[index + 1];
}
