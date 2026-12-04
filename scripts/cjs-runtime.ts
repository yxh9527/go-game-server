import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { CjsDefinition, CjsManifest, CjsNamespace } from "./cjs-types";

const requireModule = createRequire(import.meta.url);
const manifest: CjsManifest = requireModule("./cjs-manifest.json");
const modules = new Set(manifest.modules.map((file) => path.resolve(import.meta.dirname, "..", file)));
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

async function evaluate(file: string): Promise<CjsNamespace> {
  const definition: CjsDefinition = requireModule(file);
  const meta = pathToFileURL(file).href;
  waiting.set(file, new Set());
  async function localImport(specifier: string, options?: ImportCallOptions): Promise<CjsNamespace> {
    const request = String(specifier);
    const target = /^(?:\.{1,2}\/|\/|file:)/.test(request)
      ? fileURLToPath(new URL(request, meta))
      : undefined;
    if (!target || !modules.has(target)) return definition.nativeImport(request, options);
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
  try {
    const imports: CjsNamespace[] = [];
    for (const specifier of definition.imports) imports.push(await localImport(specifier));
    return await definition.execute(imports, localImport, meta);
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
