export interface CjsCompileOptions {
  root: string;
  files: ReadonlySet<string>;
}
export interface CjsManifest {
  modules: string[];
  resident: string[];
  collectible: string[];
  groups: Record<string, readonly string[]>;
}
export interface CjsSourceRecord {
  file: string;
  source: string;
  hash: string;
  dependencies?: string[];
  version?: string;
}
export type CjsGraph = Map<string, CjsSourceRecord>;
export type CjsNamespace = Readonly<Record<string, unknown>>;
export type CjsImporter = (specifier: string, options?: ImportCallOptions) => Promise<CjsNamespace>;
export type CjsRel = (
  parent: unknown,
  specifier: string,
  version?: unknown,
) => Promise<CjsNamespace>;
export type CjsLocalImporter = CjsImporter & { rel: CjsRel };
export interface CjsDefinition {
  imports: readonly string[];
  execute(
    modules: readonly CjsNamespace[],
    importer: CjsLocalImporter,
    meta: string,
  ): Promise<CjsNamespace>;
}
export type CjsWrapper = (
  module: { exports: Partial<CjsDefinition> },
  exports: Partial<CjsDefinition>,
  require: NodeJS.Require,
  filename: string,
  directory: string,
) => void;
export interface CjsStats {
  activeEntries: number;
  weakVersions: number;
  pendingEntries: number;
  dependencyWaits: number;
  compiledEntries: number;
  compileFailures: number;
}
export type CjsImportHotModule = <T = CjsNamespace>(location: string) => Promise<T>;
export interface CjsFactoryLoader {
  load: CjsImportHotModule;
  handles(location: string): boolean;
  stats(): CjsStats;
}
export type CjsFactoryMaker = () => CjsFactoryLoader;
export interface CjsFactoryCompatibility {
  [name: string]: readonly string[] | CjsFactoryMaker;
  createCollectibleEntryLoader: CjsFactoryMaker;
}
export interface CjsCompatibilityMap {
  "hot-import": {
    importHotModule: CjsImportHotModule;
    collectibleHotStats(): CjsStats;
    hotImportStats(): CjsStats & { sourceFiles: number };
    rel(meta: string | URL, specifier: string): Promise<CjsNamespace>;
  };
  "hot-loader": {
    residentModuleFiles: readonly string[];
    installHotResolver(): { stats(): CjsStats; invalidate(): void };
  };
  "hot-source-pins": {
    installHotSourcePins(): { modules: number; pinnedCalls: number; dynamicCalls: number };
  };
  "hot-entry-factory": CjsFactoryCompatibility;
}
export type CjsCompatibility = CjsCompatibilityMap[keyof CjsCompatibilityMap];
export interface CjsCompatibilityApi {
  <K extends keyof CjsCompatibilityMap>(name: K): CjsCompatibilityMap[K];
  (name: string): CjsCompatibility;
}
export interface CjsRuntime {
  start(file: string): Promise<void>;
  importHotModule: CjsImportHotModule;
  compatibility: CjsCompatibilityApi;
  stats(): CjsStats;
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
