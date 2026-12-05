export interface CjsCompileOptions {
  root: string;
  files: ReadonlySet<string>;
  bytecode?: boolean;
}
export interface CjsManifest {
  modules: string[];
  gameRelease: { version: 1; residentDigest: string };
  bytecodeTarget?: {
    node: string;
    v8: string;
    platform: NodeJS.Platform;
    arch: NodeJS.Architecture;
  };
}
export type CjsNamespace = Readonly<Record<string, unknown>>;
export type CjsImporter = (specifier: string, options?: ImportCallOptions) => Promise<CjsNamespace>;
export interface CjsDefinition {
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
