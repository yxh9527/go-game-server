import { createHash } from "node:crypto";
import type { CjsManifest } from "./cjs-types";

const catalog = "game-server/src/games/catalog.ts";
const entry = /^game-server\/src\/games\/[^/]+\/index\.ts$/;
const slotProtocol = (file: string) => file === "slots/src/core/pgEncryption.ts" || file.startsWith("slots/src/proto/");
const services = [
  ["hall", "http-handlers"],
  ["client-web", "http-handlers"],
  ["match", "business"],
  ["slots", "http/handler"],
];

/** 从常驻端追踪真实导入，在服务处理器和玩法注册处停下。两种发布图共用这条边界。 */
export function residentModules(
  hashes: ReadonlyMap<string, string>,
  dependencies: ReadonlyMap<string, ReadonlySet<string | null>>,
) {
  const boundaries = new Set(services.map(([service, name]) => `${service}/src/${name}.ts`));
  const fixed = new Set(services.map(([service]) => `${service}/src/boot.ts`));
  for (const file of hashes.keys()) {
    if (file === catalog || (file.startsWith("game-server/") && !file.startsWith("game-server/src/games/")) ||
        file.startsWith("logServer/") || file.startsWith("shared/rpc/") || file.startsWith("shared/cjs-") ||
        file === "shared/hot-import.ts" || slotProtocol(file)) {
      fixed.add(file);
    }
    // 其他服务不能替换游戏服内部模块。共享库反向引用的牌型/协议必须保持单一实例。
    if (file.startsWith("shared/")) {
      for (const target of dependencies.get(file) ?? []) {
        if (target?.startsWith("game-server/src/games/")) fixed.add(target);
      }
    }
  }
  for (const file of fixed) for (const target of dependencies.get(file) ?? []) {
    if (!target || target.startsWith("cache/") || boundaries.has(target)) continue;
    if (file === catalog && entry.test(target)) continue;
    fixed.add(target);
  }
  return fixed;
}

export function gameReleaseManifest(
  hashes: ReadonlyMap<string, string>,
  dependencies: ReadonlyMap<string, ReadonlySet<string | null>>,
  residentInputs: Iterable<string>,
  extension: string,
): CjsManifest["gameRelease"] {
  const residentRoots = new Set(residentInputs);
  const business = new Set<string>();
  function fingerprint(roots: Iterable<string>, resident: boolean) {
    const closure = new Set(roots);
    // Set iteration visits newly added dependencies; cycles are counted exactly once.
    for (const file of closure) {
      if (resident) business.delete(file);
      else if (file.startsWith("game-server/src/games/") || file.startsWith("shared/")) business.add(file);
      else residentRoots.add(file);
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
  const residentDigest = fingerprint(residentRoots, true);
  const hotModules = [...business].map(file => file.replace(/\.ts$/, extension)).sort();
  return { version: 2, residentDigest, fingerprints, hotModules };
}

/** Follow actual boot imports up to the admission boundary. Code also reachable
 * from the listener/scheduler is resident even when the business entry imports it. */
export function serviceReleaseManifests(
  hashes: ReadonlyMap<string, string>,
  dependencies: ReadonlyMap<string, ReadonlySet<string | null>>,
  extension: string,
  fixed: ReadonlySet<string>,
): NonNullable<CjsManifest["serviceReleases"]> {
  const entries: NonNullable<CjsManifest["serviceReleases"]> = {};
  const compiled = (file: string) => file.replace(/\.ts$/, extension);
  function digest(files: Set<string>, roots?: string[]) {
    const hash = createHash("sha256");
    if (roots) hash.update(JSON.stringify(roots));
    for (const file of [...files].sort()) hash.update(JSON.stringify([file, hashes.get(file)]));
    return hash.digest("hex");
  }
  for (const [service, name] of services) {
    const prefix = `${service}/src/`, entry = prefix + name + ".ts";
    const resident = new Set([prefix + "boot.ts", `${service}/package.json`, "package.json", "package-lock.json", "ecosystem.config.cjs"]);
    for (const file of hashes.keys()) {
      if ((file.startsWith("shared/") && fixed.has(file)) || file.startsWith("scripts/")) resident.add(file);
      // Wire compatibility must be checked in maintenance, not at a spin boundary.
      if (service === "slots" && slotProtocol(file)) resident.add(file);
    }
    const owned = new Set([entry]);
    function walk(files: Set<string>) {
      for (const file of files) {
        if (!hashes.has(file)) throw new Error(`Missing ${service} release input: ${file}`);
        for (const target of dependencies.get(file) ?? []) {
          if (target === null) throw new Error(`Cannot determine runtime import in ${file}`);
          if (target.startsWith("cache/") || target === entry) continue;
          if (files === owned && !target.startsWith(prefix) && !(target.startsWith("shared/") && !fixed.has(target))) resident.add(target);
          else files.add(target);
        }
      }
    }
    walk(owned);
    walk(resident);
    for (const file of resident) owned.delete(file);
    // 玩法入口集合固定；只把实际依赖的版本模块纳入各自的指纹，协议和 RPC 留在常驻包。
    const games = service === "slots"
      ? [...hashes.keys()].filter(file => /^slots\/src\/games\/[^/]+\/logic\.ts$/.test(file)).sort()
      : undefined;
    const residentDigest = digest(resident, games);
    function register(root: string, files: Set<string>) {
      entries[compiled(root)] = { residentDigest, digest: digest(files), modules: [...files].map(compiled).sort() };
    }
    register(entry, owned);
    for (const game of games ?? []) {
      if (!owned.has(game)) throw new Error(`Slot logic is outside the release graph: ${game}`);
      const closure = new Set([game]);
      for (const file of closure) {
        for (const target of dependencies.get(file) ?? []) {
          if (target && owned.has(target)) closure.add(target);
        }
      }
      register(game, closure);
    }
  }
  return entries;
}
