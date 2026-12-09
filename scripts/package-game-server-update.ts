import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { buildProduction } from "./build-prod";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const buildDir = path.join(dist, `game-server-build-${stamp}`);
const updateDir = path.join(dist, `game-server-update-${stamp}`);

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    shell: process.platform === "win32",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed with ${result.status}`);
}

await fs.mkdir(dist, { recursive: true });
if (await fs.lstat(updateDir).catch(() => null))
  throw new Error(`Refusing to overwrite existing update directory: ${updateDir}`);

try {
  run("npm", ["run", "typecheck"]);
  const built = await buildProduction({ outputDir: buildDir, bytecode: false, includeStatic: false });
  const manifest = JSON.parse(
    await fs.readFile(path.join(buildDir, "build-manifest.json"), "utf8"),
  ) as { generator?: unknown; serverFormat?: unknown; files?: unknown };
  if (
    manifest.generator !== "gogame-build-prod" ||
    manifest.serverFormat !== "commonjs-async-factory" ||
    !Array.isArray(manifest.files)
  )
    throw new Error("Production build manifest is incomplete");

  await fs.mkdir(updateDir);
  for (const directory of ["game-server", "shared"]) {
    const source = path.join(buildDir, directory);
    const stat = await fs.stat(source);
    if (!stat.isDirectory()) throw new Error(`Missing production directory: ${directory}`);
    await fs.cp(source, path.join(updateDir, directory), { recursive: true, errorOnExist: true });
  }
  await fs.copyFile(
    path.join(buildDir, "shared", "cjs-manifest.json"),
    path.join(updateDir, "cjs-manifest.json"),
  );
  const packageManifest = {
    service: "game-server",
    format: "commonjs-js",
    generatedAt: new Date().toISOString(),
    buildFiles: built.files,
    included: ["game-server/", "shared/", "cjs-manifest.json"],
    excludes: ["Lottery", "ecosystem.config.cjs", "static/", "node_modules/"],
    temporaryPoolPolicy:
      "Pool affordability and reservation caps are temporarily bypassed to restore normal gameplay. Restore and validate pool control in a later release.",
    deployment: "Upload beside the existing production package and replace the matched game-server/ and shared/ directories during a maintenance deployment. Do not copy over production configuration.",
  };
  await fs.writeFile(
    path.join(updateDir, "update-manifest.json"),
    JSON.stringify(packageManifest, null, 2) + "\n",
  );
  await fs.writeFile(
    path.join(updateDir, "UPDATE.txt"),
    [
      "gogame game-server production update",
      `Generated: ${packageManifest.generatedAt}`,
      "Format: pure CommonJS JavaScript; Node.js 24.14.1+ required.",
      "Contains: game-server/ and its matching shared/ package.",
      "Lottery is managed separately and is not included.",
      "TEMPORARY: pool affordability/reservation limits are bypassed to restore normal gameplay. Restore and test pool control in a later release.",
      "Deploy in a maintenance window. Preserve the live ecosystem.config.cjs and all credentials. Do not deploy game-server/ without its matching shared/ directory.",
      "This script only builds a package; it does not upload files or restart services.",
      "",
    ].join("\n"),
  );
  console.log(`Game-server update package: ${path.relative(root, updateDir)}`);
} catch (error) {
  await fs.rm(updateDir, { recursive: true, force: true }).catch(() => {});
  throw error;
} finally {
  await fs.rm(buildDir, { recursive: true, force: true }).catch(() => {});
}
