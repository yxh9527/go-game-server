import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { env } from "./rpc/env.ts";
import type {
  HotResolverOptions,
  HotResolver,
  HotFileRecord,
  HotResolve,
  HotResolverRegistration,
} from "./hot-loader-types.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const residentPaths = [
  "shared/hot-loader.ts",
  "shared/hot-import.ts",
  "shared/hot-watch.ts",
  "shared/rpc/env.ts",
  "shared/rpc/index.ts",
  "shared/hot-source-pins.ts",
  "shared/hot-entry-factory.ts",
  "shared/tournament-dedup-timer.ts",
  "shared/session-revocation-listener.ts",
  "shared/rpc/utils/dataCenterGrpc.ts",
  "shared/rpc/utils/dataCenterDiscovery.ts",
  "shared/rpc/utils/gogameStorageGrpc.ts",
  "shared/rpc/utils/lotteryGrpc.ts",
  "shared/rpc/implementations/prod/prodDeps.ts",
  "game-server/src/registry.ts",
  "game-server/src/rel.ts",
  "game-server/src/hot.ts",
  "hall/src/rel.ts",
  "hall/src/hot.ts",
  "hall/src/projection-watch.ts",
  "match/src/rel.ts",
  "match/src/hot.ts",
  "match/src/scheduler-loop.ts",
  // These modules own startup listeners, registry/lease state or a singleton
  // transport. Business factories may use their owners, never fork them.
  "shared/resident-tick.ts",
  "shared/rpc/cash-carry-store.ts",
  "shared/rpc/game-session-store.ts",
  "shared/rpc/implementations/prod/busRpcProd.ts",
  "game-server/src/boot.ts",
  "game-server/src/websocket-server.ts",
  "hall/src/boot.ts",
  "match/src/boot.ts",
  "client-web/src/boot.ts",
  "hall/src/game-proxy.ts",
  "hall/src/static-proxy.ts",
  "hall/src/store.ts",
].map((file) => path.resolve(projectRoot, file).toLowerCase());
export const residentModuleFiles = Object.freeze(residentPaths);
const roots = ["game-server/src", "hall/src", "client-web/src", "match/src", "shared", "cache"].map(
  (file) => path.resolve(projectRoot, file),
);
const under = (file: string, root: string): boolean => {
  const rel = path.relative(root, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

export function createHotResolver({
  directories = roots,
  residentFiles = residentPaths,
  mode = () => (env.isDev ? "dev" : "prod"),
}: HotResolverOptions = {}): HotResolver {
  const files = new Map<string, HotFileRecord>(),
    versions = new Map<string, string>(),
    recentTokens = new Map<string, boolean>(),
    presence = new Map<string, boolean>(),
    residents = new Set<string>(residentFiles.map((f) => path.resolve(f).toLowerCase()));
  const MAX_PRESENCE_ENTRIES = 4096;
  let fingerprintMode: string | undefined,
    epoch = 0;
  function advanceEpoch() {
    versions.clear();
    presence.clear();
    epoch++;
  }
  function present(file: string): boolean {
    if (presence.has(file)) return presence.get(file)!;
    const exists = fs.existsSync(file);
    if (presence.size >= MAX_PRESENCE_ENTRIES) presence.clear();
    presence.set(file, exists);
    return exists;
  }
  function record(file: string): HotFileRecord {
    const previous = files.get(file);
    if (previous?.epoch === epoch) return previous;
    // A new reload epoch must check content, even if an equal-size edit has
    // the same coarse filesystem timestamps. Reuse dependency parsing only
    // after hashing the source; each file is read once within an epoch.
    const source = fs.readFileSync(file, "utf8"),
      hash = createHash("sha256").update(source).digest("hex");
    if (previous?.hash === hash) {
      previous.epoch = epoch;
      return previous;
    }
    const dependencies = new Set<string>();
    for (const match of source.matchAll(/['"](\.{1,2}\/[^'"\r\n]+\.(?:m?[jt]s))['"]/g)) {
      const dependency = path.resolve(path.dirname(file), match[1]!);
      if (dependency !== file && directories.some((root) => under(dependency, root)))
        dependencies.add(dependency);
    }
    const next = { epoch, hash, dependencies: [...dependencies] };
    if (files.size >= 4096) files.clear();
    files.set(file, next);
    return next;
  }
  function version(file: string): string {
    if (versions.has(file)) return versions.get(file)!;
    const visited = new Set<string>(),
      pending = [file];
    while (pending.length) {
      const next = pending.pop()!;
      if (visited.has(next)) continue;
      visited.add(next);
      for (const dependency of record(next).dependencies)
        if (!residents.has(dependency.toLowerCase()) && present(dependency))
          pending.push(dependency);
    }
    const hash = createHash("sha256").update(fingerprintMode!);
    for (const dependency of [...visited].sort())
      hash.update(String(dependency)).update(record(String(dependency)).hash);
    const value = "hot-" + hash.digest("hex").slice(0, 24);
    versions.set(file, value);
    return value;
  }
  function invalidate(token: string | null | undefined): void {
    const currentMode = String(mode());
    if (
      fingerprintMode !== currentMode ||
      (token && !token.startsWith("hot-") && !recentTokens.has(token))
    ) {
      advanceEpoch();
      fingerprintMode = currentMode;
      if (token) {
        recentTokens.set(token, true);
        if (recentTokens.size > 64) recentTokens.delete(recentTokens.keys().next().value!);
      }
    }
  }
  return {
    resolve(
      specifier: Parameters<HotResolve>[0],
      context: Parameters<HotResolve>[1],
      nextResolve: Parameters<HotResolve>[2],
    ) {
      const resolved = nextResolve(specifier, context);
      if (!resolved.url?.startsWith("file:")) return resolved;
      const url = new URL(resolved.url),
        file = fileURLToPath(url);
      if (!/\.m?[jt]s$/.test(file) || !directories.some((root) => under(file, root)))
        return resolved;
      const token = url.searchParams.get("v"),
        parent = (context.parentURL && new URL(context.parentURL)) as URL | undefined;
      if (residents.has(file.toLowerCase())) {
        url.searchParams.delete("v");
        url.searchParams.delete("_hot_source");
        url.searchParams.delete("link");
        return { ...resolved, url: url.href };
      }
      if (!token && !parent?.searchParams.get("v")) return resolved;
      const requestedSource = url.searchParams.has("_hot_source");
      url.searchParams.delete("_hot_source");
      // A previously linked canonical URL is immutable. Re-resolving it as
      // current disk content would change dependencies of an old running task.
      if (token?.startsWith("hot-") && !requestedSource) return { ...resolved, url: url.href };
      invalidate(token || parent?.searchParams.get("v"));
      url.searchParams.set("v", version(file));
      return { ...resolved, url: url.href };
    },
    readSource(location: string) {
      const url = new URL(location),
        file = fileURLToPath(url),
        requested = url.searchParams.get("v");
      if (
        !requested?.startsWith("hot-") ||
        !directories.some((root) => under(file, root)) ||
        residents.has(file.toLowerCase())
      ) {
        throw TypeError("Expected a versioned hot business source");
      }
      // A weak namespace may already have been collected, or a deployment may
      // have edited this graph after resolution. Never compile today's source
      // under an old graph's URL. Already loaded namespaces bypass this read.
      advanceEpoch();
      fingerprintMode = String(mode());
      const current = version(file),
        expectedHash = record(file).hash;
      const source = fs.readFileSync(file, "utf8");
      if (
        current !== requested ||
        createHash("sha256").update(source).digest("hex") !== expectedHash
      ) {
        const error = new Error("Hot source changed before module evaluation");
        Object.assign(error, { code: "ERR_HOT_SOURCE_CHANGED" });
        throw error;
      }
      return source;
    },
    invalidate() {
      advanceEpoch();
    },
    stats() {
      return {
        sourceFiles: files.size,
        versionEntries: versions.size,
        recentTokens: recentTokens.size,
        presenceEntries: presence.size,
        maxPresenceEntries: MAX_PRESENCE_ENTRIES,
      };
    },
  };
}

const stateKey = Symbol.for("gogame.hot.content-resolver.v1");
type ResolverGlobals = typeof globalThis & { [stateKey]?: HotResolverRegistration };
export function installHotResolver(): HotResolver {
  if (!(globalThis as ResolverGlobals)[stateKey]) {
    const resolver = createHotResolver();
    (globalThis as ResolverGlobals)[stateKey] = {
      resolver,
      hook: registerHooks({ resolve: resolver.resolve }),
    };
  }
  return (globalThis as ResolverGlobals)[stateKey]!.resolver;
}
