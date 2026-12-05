import { createHash } from "node:crypto";
import type { CjsManifest } from "./cjs-types";

const catalog = "game-server/src/games/catalog.ts";
const entry = /^game-server\/src\/games\/[^/]+\/index\.ts$/;

export function gameReleaseManifest(
  hashes: ReadonlyMap<string, string>,
  dependencies: ReadonlyMap<string, ReadonlySet<string | null>>,
  residentInputs: Iterable<string>,
  extension: string,
): CjsManifest["gameRelease"] {
  const residentRoots = new Set(residentInputs);
  function fingerprint(roots: Iterable<string>, resident: boolean) {
    const closure = new Set(roots);
    // Set iteration visits newly added dependencies; cycles are counted exactly once.
    for (const file of closure) {
      // The release loader delegates every module outside games/ to the boot bundle.
      if (!resident && !file.startsWith("game-server/src/games/")) residentRoots.add(file);
      for (const target of dependencies.get(file) ?? []) {
        if (target === null) throw new Error(`Cannot determine runtime import in ${file}`);
        if (target.startsWith("cache/")) continue; // source-only development branches, never deployed
        if (resident && file === catalog && entry.test(target)) continue; // release dispatch boundary
        if (!hashes.has(target)) throw new Error(`Unresolved production dependency: ${file} -> ${target}`);
        closure.add(target);
      }
    }
    const hash = createHash("sha256");
    for (const file of [...closure].sort()) hash.update(JSON.stringify([file, hashes.get(file)]));
    return hash.digest("hex");
  }
  const fingerprints: Record<string, string> = {};
  for (const file of hashes.keys()) {
    if (entry.test(file)) fingerprints[file.replace(/\.ts$/, extension)] = fingerprint([file], false);
  }
  return { version: 2, residentDigest: fingerprint(residentRoots, true), fingerprints };
}
