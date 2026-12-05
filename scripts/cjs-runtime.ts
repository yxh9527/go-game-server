import cluster from "node:cluster";
import { realpathSync, watch } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import Module, { createRequire } from "node:module";
import { getCallSites } from "node:util";
import { compileFunction, constants } from "node:vm";
import { isReleaseManifest } from "./cjs-types";
import type { CjsDefinition, CjsImporter, CjsManifest, CjsNamespace } from "./cjs-types";
import type { ImportEx } from "../shared/import-ex";

const requireModule = createRequire(import.meta.url);
const bootManifest: unknown = requireModule("./cjs-manifest.json");
if (!isReleaseManifest(bootManifest)) throw new Error("Invalid boot manifest: " + import.meta.dirname);
const manifest: CjsManifest = bootManifest;
const extension = manifest.bytecodeTarget ? ".jsc" : ".js";
const baseRoot = path.resolve(import.meta.dirname, "..");
const games = "game-server/src/games";
const gamePrefix = games + "/";
const modules = new Set(manifest.modules.map((file) => path.join(baseRoot, file)));
const nativeImporters = new Map<string, CjsImporter>();
// A desk can keep an older game alive across A -> B -> A. Reuse that exact
// module, without retaining factories of retired versions forever.
const gameEntries = new Map<string, WeakRef<Promise<CjsNamespace>>>();
const liveGames = new WeakMap<object, Promise<CjsNamespace>>();

function localPath(request: string, file: string): string | undefined {
  if (path.isAbsolute(request)) return path.normalize(request);
  if (/^(?:\.{1,2}\/|file:)/.test(request)) return fileURLToPath(new URL(request, pathToFileURL(file)));
}

function resolveLocal(target: string, files: ReadonlySet<string>): string | undefined {
  if (files.has(target)) return target;
  const ext = path.extname(target);
  const candidate = /^(?:\.ts|\.js|\.jsc)$/.test(ext)
    ? target.slice(0, -ext.length) + extension
    : target + extension;
  if (files.has(candidate)) return candidate;
  const index = path.join(target, "index" + extension);
  if (files.has(index)) return index;
}

function relativeInside(root: string, target: string): string | undefined {
  const relative = path.relative(root, target);
  if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) {
    return relative;
  }
}

function nativeImport(file: string, request: string, options?: ImportCallOptions): Promise<CjsNamespace> {
  // Resolve native ESM imports in the caller's scope, even when the caller is bytecode.
  let importer = nativeImporters.get(file);
  if (!importer) {
    importer = compileFunction("return import(specifier, options)", ["specifier", "options"], {
      filename: file,
      importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    }) as CjsImporter;
    if (modules.has(file)) nativeImporters.set(file, importer);
  }
  return importer(path.isAbsolute(request) ? pathToFileURL(request).href : request, options);
}

function scriptPath(file: string): string {
  return file.startsWith("file:") ? fileURLToPath(file) : file;
}

function readReleaseDefinition(file: string, residentFile: string): CjsDefinition {
  // Use the installed JS/JSC decoder without registering release factories in Node's require cache.
  const compiled = new Module(file);
  compiled.filename = residentFile;
  compiled.paths = createRequire(residentFile).resolve.paths("gogame") ?? [];
  const decode = requireModule.extensions[extension];
  if (!decode) throw new Error("No CommonJS decoder for game release format " + extension);
  decode(compiled, file);
  return compiled.exports as CjsDefinition;
}

function createLoader(files: ReadonlySet<string>, releaseRoot?: string, fingerprints?: Record<string, string>, service = false) {
  const evaluations = new Map<string, Promise<CjsNamespace>>();
  const waiting = new Map<string, Set<string>>();

  function waitsFor(file: string, target: string, seen = new Set<string>()): boolean {
    if (file === target) return true;
    const dependencies = waiting.get(file);
    if (!dependencies || seen.has(file)) return false;
    seen.add(file);
    for (const dependency of dependencies) if (waitsFor(dependency, target, seen)) return true;
    return false;
  }

  function residentFile(file: string): string {
    const relative = releaseRoot && relativeInside(releaseRoot, file);
    return relative === undefined ? file : path.join(baseRoot, relative);
  }

  async function importFrom(file: string, request: string, options?: ImportCallOptions): Promise<CjsNamespace> {
    const requested = localPath(request, file);
    let target: string | undefined;
    if (releaseRoot) {
      const relative = requested === undefined ? undefined : (
        relativeInside(releaseRoot, requested) ?? relativeInside(baseRoot, requested)
      )?.replaceAll(path.sep, "/");
      if (relative !== undefined) target = resolveLocal(path.join(releaseRoot, relative), files);
      if (!target && !service && (relative === games || relative?.startsWith(gamePrefix))) {
        throw new Error(`Game release is missing a compiled module: ${relative}`);
      }
      if (!target) {
        // External packages and resident module instances stay anchored to the boot bundle.
        if (requested && (path.isAbsolute(request) || request.startsWith("file:"))) {
          const mapped = residentFile(requested);
          if (mapped !== requested) {
            const url = pathToFileURL(mapped);
            if (request.startsWith("file:")) {
              const original = new URL(request);
              url.search = original.search;
              url.hash = original.hash;
            }
            request = url.href;
          }
        }
        return resident.importFrom(residentFile(file), request, options);
      }
    } else {
      target = requested && resolveLocal(requested, files);
      if (!target) return nativeImport(file, request, options);
    }
    const dependencies = waiting.get(file);
    if (!dependencies) return load(target);
    if (waiting.has(target) && waitsFor(target, file))
      throw new Error("Cyclic async CommonJS import: " + target);
    dependencies.add(target);
    try {
      return await load(target);
    } finally {
      dependencies.delete(target);
    }
  }

  async function evaluate(file: string): Promise<CjsNamespace> {
    const definition: CjsDefinition = releaseRoot
      ? readReleaseDefinition(file, residentFile(file))
      : requireModule(file);
    waiting.set(file, new Set());
    try {
      const imports: CjsNamespace[] = [];
      for (const specifier of definition.imports) imports.push(await importFrom(file, specifier));
      const dynamic: CjsImporter = releaseRoot
        ? (specifier, options) => importFrom(file, String(specifier), options)
        : (specifier, options) => globalThis.importEx(specifier, options, file);
      let releaseGlobals: ((receiver: unknown) => unknown) | undefined;
      if (releaseRoot && definition.usesImportEx) {
        const scopedImportEx: ImportEx = <T>(
          specifier: string | URL,
          options?: ImportCallOptions,
          parentFile?: string,
        ) => importFrom(
          parentFile === undefined ? file : scriptPath(parentFile),
          String(specifier),
          options,
        ) as Promise<T>;
        const scopedGlobals = { importEx: scopedImportEx };
        releaseGlobals = (receiver) => receiver === globalThis ? scopedGlobals : receiver;
      }
      return await definition.execute(imports, dynamic, pathToFileURL(file).href, releaseGlobals);
    } finally {
      waiting.delete(file);
    }
  }

  function load(file: string): Promise<CjsNamespace> {
    const existing = evaluations.get(file);
    if (existing) return existing;
    if (!files.has(file)) return Promise.reject(new Error("Not a compiled CommonJS module: " + file));
    let key: string | undefined;
    if (releaseRoot && fingerprints) {
      const relative = path.relative(releaseRoot, file).replaceAll(path.sep, "/");
      const digest = fingerprints[relative];
      if (digest) {
        if (manifest.gameRelease.fingerprints[relative] === digest) return resident.load(path.join(baseRoot, relative));
        key = relative + ":" + digest;
        const cached = gameEntries.get(key)?.deref();
        if (cached) return cached;
      }
    }
    const evaluation = Promise.resolve().then(() => evaluate(file));
    evaluations.set(file, evaluation);
    if (key) {
      gameEntries.set(key, new WeakRef(evaluation));
      void evaluation.then((namespace) => {
        const game = namespace.default;
        if (game && typeof game === "object") liveGames.set(game, evaluation);
      }, () => { gameEntries.delete(key); });
    }
    return evaluation;
  }

  return { importFrom, load };
}

const resident = createLoader(modules);

globalThis.importEx = async function <T>(
  specifier: string | URL,
  options?: ImportCallOptions,
  parentFile?: string,
): Promise<T> {
  const caller = parentFile ?? getCallSites(2)[1].scriptName;
  return resident.importFrom(scriptPath(caller), String(specifier), options) as Promise<T>;
};

async function requireReleaseFile(file: string): Promise<void> {
  if (await realpath(file) !== file || !(await stat(file)).isFile()) {
    throw new Error("Game release artifact must be a regular file: " + file);
  }
}

async function readCandidate(absoluteReleaseDirectory: string) {
  if (!path.isAbsolute(absoluteReleaseDirectory)) throw new Error("Game release directory must be absolute");
  const releaseRoot = await realpath(absoluteReleaseDirectory);
  if (releaseRoot === await realpath(baseRoot)) throw new Error("Game release directory must differ from the base bundle");
  const manifestFile = path.join(releaseRoot, "shared/cjs-manifest.json");
  await requireReleaseFile(manifestFile);
  const release: unknown = JSON.parse(await readFile(manifestFile, "utf8"));
  if (!isReleaseManifest(release)) throw new Error("Invalid game release manifest: " + manifestFile);
  const target = release.bytecodeTarget;
  if (
    Boolean(target) !== Boolean(manifest.bytecodeTarget) ||
    (target && (target.node !== process.versions.node || target.v8 !== process.versions.v8 ||
      target.platform !== process.platform || target.arch !== process.arch))
  ) throw new Error("Incompatible game release runtime target: " + manifestFile);
  return { releaseRoot, manifestFile, release };
}

globalThis.loadServiceRelease = async (directory, entry) => {
  const compiled = entry.replace(/\.ts$/, extension);
  const boot = manifest.serviceReleases?.[compiled];
  const { releaseRoot, release } = await readCandidate(directory);
  const scope = release.serviceReleases?.[compiled];
  if (!boot || !scope || scope.residentDigest !== boot.residentDigest)
    throw new Error(`Incompatible service release: ${entry}`);
  if (scope.digest === boot.digest) return resident.load(path.join(baseRoot, compiled));
  const files = new Set(scope.modules.map(file => path.join(releaseRoot, file)));
  await Promise.all([...files].map(requireReleaseFile));
  return createLoader(files, releaseRoot, undefined, true).load(path.join(releaseRoot, compiled));
};

globalThis.loadGameRelease = async function <T>(absoluteReleaseDirectory: string): Promise<T> {
  const { releaseRoot, manifestFile, release } = await readCandidate(absoluteReleaseDirectory);
  if (release.gameRelease.residentDigest !== manifest.gameRelease.residentDigest) {
    throw new Error("Incompatible game release resident modules: " + manifestFile);
  }
  const bootEntries = Object.keys(manifest.gameRelease.fingerprints);
  if (Object.keys(release.gameRelease.fingerprints).length !== bootEntries.length ||
    bootEntries.some((file) => !Object.hasOwn(release.gameRelease.fingerprints, file))) {
    throw new Error("Incompatible game release entry set: " + manifestFile);
  }
  const files = new Set<string>();
  for (const file of release.modules) if (file.startsWith(gamePrefix)) files.add(path.join(releaseRoot, file));
  const catalog = path.join(releaseRoot, games, "catalog" + extension);
  if (!files.has(catalog)) throw new Error("Game release manifest is missing the catalog: " + manifestFile);
  await Promise.all([...files].map(requireReleaseFile));
  for (const [key, reference] of gameEntries) if (!reference.deref()) gameEntries.delete(key);
  return createLoader(files, releaseRoot, release.gameRelease.fingerprints).load(catalog) as Promise<T>;
};

export function load(file: string): Promise<CjsNamespace> {
  return resident.load(file);
}

function watchSharedModules(root: string): void {
  const shared = import.meta.dirname;
  if (realpathSync(root) !== realpathSync(shared)) {
    throw new Error(`GOGAME_IMPORT_WATCH_ROOT must point to ${shared}`);
  }

  const directories = new Set<string>();
  for (const file of modules) {
    const relative = path.relative(shared, file);
    const parts = relative.split(path.sep);
    if (parts[0] === ".." || path.isAbsolute(relative) || parts.includes("static")) continue;
    if (path.extname(relative) === extension) directories.add(path.dirname(file));
  }

  for (const directory of directories) {
    const warn = (error: unknown) => console.warn(`[importEx] watch failed: ${directory}`, error);
    try {
      watch(directory, { persistent: false }, (event, name) => {
        if (!name) return;
        const file = path.join(directory, name);
        if (modules.has(file)) console.info(`[importEx] ${event}: ${path.relative(shared, file)}`);
      }).on("error", warn);
    } catch (error) {
      warn(error);
    }
  }
}

export async function start(file: string): Promise<void> {
  process.env.NODE_ENV = "production";
  process.env.GOGAME_ENV = "prod";
  process.env.IS_DEV = "0";
  const watchRoot = process.env.GOGAME_IMPORT_WATCH_ROOT;
  if (watchRoot && cluster.isPrimary) {
    try {
      watchSharedModules(watchRoot);
    } catch (error) {
      console.warn(`[importEx] watch disabled: ${watchRoot}`, error);
    }
  }
  try {
    await load(file);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
