export interface CjsCompileOptions {
  root: string;
  files: ReadonlySet<string>;
}
export interface CjsManifest {
  modules: string[];
}
export type CjsNamespace = Readonly<Record<string, unknown>>;
export type CjsImporter = (specifier: string, options?: ImportCallOptions) => Promise<CjsNamespace>;
export interface CjsDefinition {
  imports: readonly string[];
  nativeImport: CjsImporter;
  execute(modules: readonly CjsNamespace[], importer: CjsImporter, meta: string): Promise<CjsNamespace>;
}
export interface CjsRuntime {
  load(file: string): Promise<CjsNamespace>;
  start(file: string): Promise<void>;
}
export interface ProductionBuildOptions {
  outputDir?: string;
  includeStatic?: boolean;
}
export interface ProductionBuildManifest {
  generator: "gogame-build-prod";
  environment: "prod";
  includesStatic: boolean;
  files: string[];
  serverFormat?: "commonjs-async-factory";
}
export interface ProductionPackage extends Record<string, unknown> {
  scripts?: Record<string, string>;
  workspaces?: string[];
  devDependencies?: unknown;
  files?: unknown;
}
