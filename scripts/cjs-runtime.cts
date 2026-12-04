"use strict";
import type {
  CjsManifest,
  CjsGraph,
  CjsSourceRecord,
  CjsNamespace,
  CjsDefinition,
  CjsWrapper,
  CjsStats,
  CjsFactoryMaker,
  CjsFactoryCompatibility,
  CjsCompatibilityMap,
  CjsCompatibility,
  CjsRuntime,
} from "./cjs-types.cts";
const fs: typeof import("node:fs") = require("node:fs");
const path: typeof import("node:path") = require("node:path");
const { pathToFileURL, fileURLToPath }: typeof import("node:url") = require("node:url");
const { createHash }: typeof import("node:crypto") = require("node:crypto");
const { compileFunction }: typeof import("node:vm") = require("node:vm");
const { createRequire }: typeof import("node:module") = require("node:module");
const manifest: CjsManifest = require("./cjs-manifest.json");
const root = path.resolve(__dirname, "..");
const selected = new Set<string>(
  manifest.collectible.map((file) => path.resolve(root, file).toLowerCase()),
);
const resident = new Set<string>(
  manifest.resident.map((file) => path.resolve(root, file).toLowerCase()),
);
const files = manifest.modules.map((file) => path.resolve(root, file));
const known = new Set<string>(files.map((file) => file.toLowerCase()));
const latest = new Map<string, { version: string; module: CjsNamespace }>(),
  weak = new Map<string, WeakRef<CjsNamespace>>(),
  residents = new Map<string, Promise<CjsNamespace>>(),
  pending = new Map<string, Promise<CjsNamespace>>();
let compiled = 0,
  failures = 0,
  currentGraph: CjsGraph | undefined;

function key(file: string): string {
  return path.resolve(file).toLowerCase();
}
function snapshot(): CjsGraph {
  const graph: CjsGraph = new Map();
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const hash = createHash("sha256").update(source).digest("hex");
    const previous = currentGraph?.get(key(file));
    graph.set(key(file), previous?.hash === hash ? { ...previous } : { file, source, hash });
  }
  for (const record of graph.values()) {
    const dependencies = new Set<string>();
    for (const match of record.source.matchAll(/['"](\.{1,2}\/[^'"\r\n]+\.cjs)['"]/g)) {
      const file = path.resolve(path.dirname(record.file), match[1]!);
      if (known.has(key(file)) && !resident.has(key(file))) dependencies.add(key(file));
    }
    record.dependencies = [...dependencies];
    delete record.version;
  }
  function version(record: CjsSourceRecord): string {
    if (record.version) return record.version;
    const visited = new Set<string>(),
      queue = [key(record.file)];
    while (queue.length) {
      const file = queue.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      for (const dependency of graph.get(file)!.dependencies!) queue.push(dependency);
    }
    const hash = createHash("sha256");
    for (const file of [...visited].sort()) hash.update(file).update(graph.get(file)!.hash);
    return (record.version = hash.digest("hex").slice(0, 24));
  }
  for (const record of graph.values()) version(record);
  currentGraph = graph;
  return graph;
}

function locationOf(specifier: string, parent: string | URL): string | null {
  if (specifier.startsWith("file:")) return fileURLToPath(specifier);
  if (specifier.startsWith(".")) return fileURLToPath(new URL(specifier, parent));
  if (path.isAbsolute(specifier)) return specifier;
  return null;
}
function stats(): CjsStats {
  let active = 0;
  for (const file of latest.keys()) if (selected.has(file)) active++;
  return {
    activeEntries: active,
    weakVersions: weak.size,
    pendingEntries: pending.size,
    dependencyWaits: 0,
    compiledEntries: compiled,
    compileFailures: failures,
  };
}

async function load(
  file: string,
  graph: CjsGraph,
  ancestors = new Set<string>(),
): Promise<CjsNamespace> {
  const id = key(file),
    record = graph.get(id);
  if (!record) throw new Error("CJS module is not in production manifest: " + file);
  if (resident.has(id) && residents.has(id)) return residents.get(id)!;
  const version = id + "?" + record.version;
  const active = latest.get(id);
  if (active?.version === version) return active.module;
  const retained = weak.get(version)?.deref();
  if (retained) return retained;
  if (ancestors.has(id)) throw new Error("Cyclic async CJS factory: " + file);
  if (pending.has(version)) return pending.get(version)!;
  const task = evaluate(record, graph, new Set<string>([...ancestors, id]));
  pending.set(version, task);
  if (resident.has(id)) residents.set(id, task);
  try {
    return await task;
  } catch (error) {
    if (selected.has(id)) failures++;
    residents.delete(id);
    throw error;
  } finally {
    pending.delete(version);
  }
}

// Separate activation prevents a new version's exported functions from retaining
// the old version through a cache-lookup variable. Graph ownership stays local.
async function evaluate(
  record: CjsSourceRecord,
  graph: CjsGraph,
  ancestors: Set<string>,
): Promise<CjsNamespace> {
  const module: { exports: Partial<CjsDefinition> } = { exports: {} },
    nodeRequire = createRequire(record.file);
  const wrapper = compileFunction(
    record.source,
    ["module", "exports", "require", "__filename", "__dirname"],
    {
      filename: record.file,
      contextExtensions: [Object.freeze(Object.create(null))],
    },
  ) as CjsWrapper;
  wrapper(module, module.exports, nodeRequire, record.file, path.dirname(record.file));
  const definition = module.exports as CjsDefinition;
  const meta = pathToFileURL(record.file);
  if (!resident.has(key(record.file))) meta.searchParams.set("v", "cjs-" + record.version);
  const owned = new Map<string, Promise<CjsNamespace>>();
  function localImport(specifier: string, options?: ImportCallOptions): Promise<CjsNamespace> {
    const file = locationOf(specifier, meta);
    if (!file || !known.has(key(file))) {
      if (file && (specifier.startsWith(".") || specifier.startsWith("file:")))
        return import(pathToFileURL(file).href, options);
      // Resolve installed dependencies relative to the deployed package.
      if (specifier.startsWith("node:")) return import(specifier, options);
      return import(pathToFileURL(nodeRequire.resolve(specifier)).href, options);
    }
    const id = key(file);
    if (!owned.has(id)) owned.set(id, load(file, graph, ancestors));
    return owned.get(id)!;
  }
  localImport.rel = (_parent: unknown, specifier: string, _version?: unknown) =>
    localImport(specifier);
  const dependencies: CjsNamespace[] = [];
  for (const specifier of definition.imports) dependencies.push(await localImport(specifier));
  const namespace = await definition.execute(dependencies, localImport, meta.href);
  const id = key(record.file),
    version = id + "?" + record.version;
  latest.set(id, { version, module: namespace });
  weak.set(version, new WeakRef(namespace));
  while (weak.size > 512) weak.delete(weak.keys().next().value!);
  if (selected.has(id)) compiled++;
  return namespace;
}

function importHotModule<T = CjsNamespace>(location: string): Promise<T> {
  const file = location.startsWith("file:") ? fileURLToPath(location) : path.resolve(location);
  return load(file, snapshot()) as Promise<T>;
}
function compatibility<K extends keyof CjsCompatibilityMap>(name: K): CjsCompatibilityMap[K];
function compatibility(name: string): CjsCompatibility;
function compatibility(name: string): CjsCompatibility {
  if (name === "hot-import")
    return {
      importHotModule,
      collectibleHotStats: stats,
      hotImportStats: () => ({ sourceFiles: files.length, ...stats() }),
      rel: (meta, specifier) => importHotModule(new URL(specifier, meta).href),
    };
  if (name === "hot-loader")
    return {
      residentModuleFiles: Object.freeze(
        manifest.resident.map((file) => path.resolve(root, file).toLowerCase()),
      ),
      installHotResolver: () => ({ stats, invalidate() {} }),
    };
  if (name === "hot-source-pins")
    return { installHotSourcePins: () => ({ modules: 0, pinnedCalls: 0, dynamicCalls: 0 }) };
  if (name === "hot-entry-factory") {
    const values: Record<string, readonly string[] | CjsFactoryMaker> = {};
    for (const [name, paths] of Object.entries(manifest.groups))
      values[name] = Object.freeze(paths.map((file) => path.join(root, file)));
    values.createCollectibleEntryLoader = () => ({
      load: importHotModule,
      handles: (location: string) => selected.has(key(fileURLToPath(location))),
      stats,
    });
    return values as CjsFactoryCompatibility;
  }
  throw new Error("Unknown CJS compatibility module: " + name);
}

async function start(file: string): Promise<void> {
  process.env.NODE_ENV = "production";
  process.env.GOGAME_ENV = "prod";
  process.env.IS_DEV = "0";
  try {
    await load(file, snapshot());
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
module.exports = { start, importHotModule, compatibility, stats } satisfies CjsRuntime;
