import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDir, resolvePython, runCommand, runMain, sanitizeHtmlDocument } from "../../shared/cli-utils.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

await runMain(async () => {
  if (process.argv.length !== 3) {
    throw new Error("Usage: bun ./.codex/skills/cocos-creator-2x-network-export/scripts/export_current_tab.mjs <output-dir>");
  }

  const outputDir = path.resolve(process.argv[2]);
  const snapshotJson = path.join(outputDir, "cc-api-load-snapshot.json");
  const htmlPath = path.join(outputDir, "game.html");

  ensureDir(outputDir);
  const loadScript = readFileSync(path.join(scriptDir, "load_all_cc_assets_via_api.js"), "utf8");
  writeFileSync(snapshotJson, `${runCommand("playwright-cli", ["--raw", "eval", loadScript])}\n`, "utf8");
  writeFileSync(htmlPath, sanitizeHtmlDocument(runCommand("playwright-cli", ["--raw", "eval", "document.documentElement.outerHTML"])), "utf8");

  const python = resolvePython();
  runCommand(python.command, [...python.prefixArgs, path.join(scriptDir, "download_original_named_resources.py"), snapshotJson, path.join(outputDir, "cc-api-network-files")], { stdio: "inherit" });
}, "Cocos export failed");
