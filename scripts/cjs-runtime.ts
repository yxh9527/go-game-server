import cluster from "node:cluster";
import { realpathSync, watch } from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { getCallSites } from "node:util";
import { compileFunction, constants } from "node:vm";
import type { CjsDefinition, CjsImporter, CjsManifest, CjsNamespace } from "./cjs-types";

const requireModule = createRequire(import.meta.url);
const manifest: CjsManifest = requireModule("./cjs-manifest.json");
const extension = manifest.bytecodeTarget ? ".jsc" : ".js";
const modules = new Set(manifest.modules.map((file) => path.resolve(import.meta.dirname, "..", file)));
const evaluations = new Map<string, Promise<CjsNamespace>>();
const waiting = new Map<string, Set<string>>();
const nativeImporters = new Map<string, CjsImporter>();

function waitsFor(file: string, target: string, seen = new Set<string>()): boolean {
  if (file === target) return true;
  const dependencies = waiting.get(file);
  if (!dependencies || seen.has(file)) return false;
  seen.add(file);
  for (const dependency of dependencies) if (waitsFor(dependency, target, seen)) return true;
  return false;
}

function resolveLocal(request: string, file: string): string | undefined {
  const target = path.isAbsolute(request)
    ? path.normalize(request)
    : /^(?:\.{1,2}\/|file:)/.test(request)
      ? fileURLToPath(new URL(request, pathToFileURL(file)))
      : undefined;
  if (!target || modules.has(target)) return target;
  const ext = path.extname(target);
  const candidate = /^(?:\.ts|\.js|\.jsc)$/.test(ext)
    ? target.slice(0, -ext.length) + extension
    : target + extension;
  if (modules.has(candidate)) return candidate;
  const index = path.join(target, "index" + extension);
  if (modules.has(index)) return index;
}

async function importFrom(
  file: string,
  request: string,
  options?: ImportCallOptions,
): Promise<CjsNamespace> {
  const target = resolveLocal(request, file);
  if (!target) {
    // Resolve native ESM imports in the caller's module scope, even when the caller is bytecode.
    let nativeImport = nativeImporters.get(file);
    if (!nativeImport) {
      nativeImport = compileFunction("return import(specifier, options)", ["specifier", "options"], {
        filename: file,
        importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      }) as CjsImporter;
      nativeImporters.set(file, nativeImport);
    }
    return nativeImport(path.isAbsolute(request) ? pathToFileURL(request).href : request, options);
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

globalThis.importEx = async function <T>(
  specifier: string | URL,
  options?: ImportCallOptions,
  parentFile?: string,
): Promise<T> {
  const caller = parentFile ?? getCallSites(2)[1].scriptName;
  const file = caller.startsWith("file:") ? fileURLToPath(caller) : caller;
  return importFrom(file, String(specifier), options) as Promise<T>;
};

async function evaluate(file: string): Promise<CjsNamespace> {
  const definition: CjsDefinition = requireModule(file);
  waiting.set(file, new Set());
  try {
    const imports: CjsNamespace[] = [];
    for (const specifier of definition.imports) imports.push(await importFrom(file, specifier));
    const dynamic: CjsImporter = (specifier, options) => globalThis.importEx(specifier, options, file);
    return await definition.execute(imports, dynamic, pathToFileURL(file).href);
  } finally {
    waiting.delete(file);
  }
}

export function load(file: string): Promise<CjsNamespace> {
  const existing = evaluations.get(file);
  if (existing) return existing;
  if (!modules.has(file)) return Promise.reject(new Error("Not a compiled CommonJS module: " + file));
  const evaluation = Promise.resolve().then(() => evaluate(file));
  evaluations.set(file, evaluation);
  return evaluation;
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
