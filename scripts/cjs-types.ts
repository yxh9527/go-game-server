export interface CjsCompileOptions {
  root: string;
  files: ReadonlySet<string>;
  bytecode?: boolean;
  /** Build-only: resolved source paths relative to root, or null for an opaque request. */
  dependencies?: Set<string | null>;
}
export interface CjsManifest {
  modules: string[];
  gameRelease: { version: 2; residentDigest: string; fingerprints: Record<string, string>; hotModules?: string[] };
  serviceReleases?: Record<string, { residentDigest: string; digest: string; modules: string[] }>;
  bytecodeTarget?: {
    node: string;
    v8: string;
    platform: NodeJS.Platform;
    arch: NodeJS.Architecture;
  };
}

export function isReleaseManifest(value: unknown): value is CjsManifest {
  if (!value || typeof value !== "object") return false;
  const { gameRelease, modules, bytecodeTarget } = value as Partial<CjsManifest>;
  const digest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  if (gameRelease?.version !== 2 || !digest(gameRelease.residentDigest) ||
    !gameRelease.fingerprints || typeof gameRelease.fingerprints !== "object" || Array.isArray(gameRelease.fingerprints) ||
    (bytecodeTarget !== undefined && (!bytecodeTarget || typeof bytecodeTarget !== "object" ||
      typeof bytecodeTarget.node !== "string" || typeof bytecodeTarget.v8 !== "string" ||
      typeof bytecodeTarget.platform !== "string" || typeof bytecodeTarget.arch !== "string")) ||
    !Array.isArray(modules)) return false;
  const suffix = bytecodeTarget ? ".jsc" : ".js";
  let entries = 0;
  for (const file of modules) {
    if (typeof file !== "string" || !file.endsWith(suffix) || /[\\:\0]/.test(file) ||
      file.split("/").some((part) => !part || part === "." || part === "..")) return false;
    if (/^game-server\/src\/games\/[^/]+\/index\.(js|jsc)$/.test(file)) {
      if (!Object.hasOwn(gameRelease.fingerprints, file) || !digest(gameRelease.fingerprints[file])) return false;
      entries++;
    }
  }
  const services = (value as CjsManifest).serviceReleases;
  if (services !== undefined) {
    if (!services || typeof services !== "object" || Array.isArray(services)) return false;
    const files = new Set(modules);
    for (const [entry, scope] of Object.entries(services)) {
      const prefix = /^(hall|client-web|match|slots)\/src\//.exec(entry)?.[0];
      if (!prefix || !files.has(entry) || !scope || !digest(scope.digest) || !digest(scope.residentDigest) ||
        !Array.isArray(scope.modules) || !scope.modules.includes(entry) ||
        !scope.modules.every(file => files.has(file) && (file.startsWith(prefix) || file.startsWith("shared/")))) return false;
    }
  }
  return entries === Object.keys(gameRelease.fingerprints).length && new Set(modules).size === modules.length;
}
export type CjsNamespace = Readonly<Record<string, unknown>>;
export type CjsImporter = (specifier: string, options?: ImportCallOptions) => Promise<CjsNamespace>;
export interface CjsDefinition {
  hot?: { file: string; digest: string; dependencies: string[] };
  imports: readonly string[];
  usesImportEx?: true;
  execute(
    modules: readonly CjsNamespace[],
    importer: CjsImporter,
    meta: string,
    releaseGlobals?: (receiver: unknown) => unknown,
  ): Promise<CjsNamespace>;
}
export interface CjsRuntime {
  load(file: string): Promise<CjsNamespace>;
  start(file: string): Promise<void>;
}
export interface ProductionBuildOptions {
  outputDir?: string;
  includeStatic?: boolean;
  bytecode?: boolean;
}
export interface ProductionBuildManifest {
  generator: "gogame-build-prod";
  environment: "prod";
  includesStatic: boolean;
  files: string[];
  serverFormat?: "commonjs-async-factory";
}
export interface ProductionPackage extends Record<string, unknown> {
  type?: "module" | "commonjs";
  scripts?: Record<string, string>;
  workspaces?: string[];
  devDependencies?: unknown;
  files?: unknown;
}
