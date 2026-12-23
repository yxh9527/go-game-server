import fs from "node:fs/promises";
import path from "node:path";
import type { DeploymentExportMarker } from "./deployment-types";

export async function exportProduction(
  source: string = "/Server",
  destination: string = "/export",
): Promise<void> {
  const marker = JSON.parse(
    await fs.readFile(path.join(source, "build-manifest.json"), "utf8"),
  ) as DeploymentExportMarker;
  if (
    marker.generator !== "gogame-build-prod" ||
    marker.serverFormat !== "commonjs-async-factory"
  ) {
    throw new Error("Source is not a compiled gogame production package");
  }
  // Never replace an existing deployment/configuration from a startup helper.
  // The bind mount must already exist; do not create arbitrary target paths.
  if ((await fs.readdir(destination)).length)
    throw new Error("Export directory must be empty; existing deployment was not changed");
  const required = ["logServer", "hall", "match", "client-web", "game-server", "slots", "shared", "ecosystem.config.cjs"];
  if (marker.includesStatic !== false) required.push("static");
  for (const file of required) await fs.access(path.join(source, file));
  for (const file of await fs.readdir(source)) {
    if (file === "node_modules" || file === "logs") continue;
    await fs.cp(path.join(source, file), path.join(destination, file), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }
  console.log("Production package exported. node_modules remains in the image.");
}
if (import.meta.main)
  exportProduction().catch((error: unknown) => {
    console.error((error as { message?: unknown }).message);
    process.exitCode = 1;
  });
