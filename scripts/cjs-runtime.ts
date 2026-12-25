import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import Module, { createRequire } from "node:module";
import { getCallSites } from "node:util";
import { compileFunction, constants, runInThisContext, type Script } from "node:vm";
import type { createHotSource, HotSource } from "../shared/hot-import";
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

function createLoader(factories?: ReadonlyMap<string, CjsDefinition>, fingerprints?: Record<string, string>) {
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

  async function importFrom(file: string, request: string, options?: ImportCallOptions): Promise<CjsNamespace> {
    const requested = localPath(request, file);
    const target = requested && resolveLocal(requested, modules);
    if (!target) return nativeImport(file, request, options);
    if (factories && !factories.has(target)) return resident.load(target);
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
    const definition: CjsDefinition = factories?.get(file) ?? requireModule(file);
    waiting.set(file, new Set());
    try {
      const imports: CjsNamespace[] = [];
      for (const specifier of definition.imports) imports.push(await importFrom(file, specifier));
      const dynamic: CjsImporter = factories
        ? (specifier, options) => importFrom(file, String(specifier), options)
        : (specifier, options) => globalThis.importEx(specifier, options, file);
      let releaseGlobals: ((receiver: unknown) => unknown) | undefined;
      if (factories && definition.usesImportEx) {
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
    if (!modules.has(file)) return Promise.reject(new Error("Not a compiled CommonJS module: " + file));
    let key: string | undefined;
    if (fingerprints) {
      const relative = path.relative(baseRoot, file).replaceAll(path.sep, "/");
      const digest = fingerprints[relative];
      if (digest) {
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

const resident = createLoader();

// bytenode 2.1.0 的 runBytecode 不传 filename，等长字节码会命中同一个 V8 脚本缓存。
// 与其 .jsc 扩展使用相同解码器，传入本批内容标识；业务模块的真实路径仍保持不变。
const bytecode: { generateScript(bytes: Buffer, filename: string): Script } | undefined = extension === ".jsc"
  ? requireModule("bytenode/lib/bytecode-runtime")(requireModule("bytenode").compileCode, false)
  : undefined;
function decodeFactory(file: string, bytes: Buffer, hash: string): CjsDefinition {
  const compiled = new Module(file);
  const wrapper = bytecode
    ? bytecode.generateScript(bytes, `${file}#${hash}`).runInThisContext()
    : runInThisContext(Module.wrap(bytes.toString("utf8")), { filename: file });
  wrapper.call(compiled.exports, compiled.exports, createRequire(file), compiled, file, path.dirname(file));
  return compiled.exports as CjsDefinition;
}

const hotSources = new Map<string, HotSource>();
globalThis.hotSource = (entry) => {
  const compiled = entry.replace(/\.ts$/, extension);
  const existing = hotSources.get(compiled);
  if (existing) return existing;
  const catalog = compiled === `${games}/catalog${extension}`;
  const scope = manifest.serviceReleases?.[compiled];
  const files = catalog ? manifest.gameRelease.hotModules : scope?.modules;
  if (!files || files.some(file => !modules.has(path.join(baseRoot, file)))) throw new Error(`Invalid hot entry: ${entry}`);
  const { createHotSource: start }: { createHotSource: typeof createHotSource } = requireModule("./hot-import" + extension);
  const source = start({
    root: baseRoot, entry: compiled, files,
    residentDigest: catalog ? manifest.gameRelease.residentDigest : scope!.residentDigest,
    original: file => requireModule(file),
    decode: decodeFactory,
    evaluate(definitions, fingerprints) {
      const target = path.join(baseRoot, compiled);
      if (catalog) {
        definitions.set(target, requireModule(target));
        for (const [key, ref] of gameEntries) if (!ref.deref()) gameEntries.delete(key);
      }
      return createLoader(definitions, catalog ? fingerprints : undefined).load(target);
    },
  });
  hotSources.set(compiled, source);
  return source;
};

globalThis.importEx = async function <T>(
  specifier: string | URL,
  options?: ImportCallOptions,
  parentFile?: string,
): Promise<T> {
  const caller = parentFile ?? getCallSites(2)[1].scriptName;
  return resident.importFrom(scriptPath(caller), String(specifier), options) as Promise<T>;
};

export function load(file: string): Promise<CjsNamespace> {
  return resident.load(file);
}

export async function start(file: string): Promise<void> {
  process.env.NODE_ENV = "production";
  process.env.GOGAME_ENV = "prod";
  process.env.IS_DEV = "0";
  try {
    await load(file);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
