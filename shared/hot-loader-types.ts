import type { ModuleHooks, ResolveHookContext, ResolveFnOutput } from "node:module";
import type { Program } from "acorn";

export type HotNextResolve = (
  specifier: string,
  context?: Partial<ResolveHookContext>,
) => ResolveFnOutput;
export type HotResolve = (
  specifier: string,
  context: Partial<ResolveHookContext>,
  next: HotNextResolve,
) => ResolveFnOutput;
export interface HotSourceResolver {
  resolve: HotResolve;
  readSource(location: string): string;
}
export interface HotResolverStats {
  sourceFiles: number;
  versionEntries: number;
  recentTokens: number;
  presenceEntries: number;
  maxPresenceEntries: number;
}
export interface HotResolver extends HotSourceResolver {
  invalidate(): void;
  stats(): HotResolverStats;
}
export interface HotResolverOptions {
  directories?: readonly string[];
  residentFiles?: readonly string[];
  mode?: () => unknown;
}
export interface HotFileRecord {
  epoch: number;
  hash: string;
  dependencies: string[];
}
export interface HotResolverRegistration {
  resolver: HotResolver;
  hook: ModuleHooks;
}
export interface HotSourceEdit {
  start: number;
  end: number;
  text: string;
}
export interface HotSourcePlan {
  edits: HotSourceEdit[];
  prefix: string;
  pinned: number;
  dynamic: number;
}
export interface HotPinOptions {
  ast?: Program;
  importExpression?: (expression: string) => string;
}
export interface HotPinState {
  modules: number;
  pinnedCalls: number;
  dynamicCalls: number;
  hook?: ModuleHooks;
}
export type HotNamespace = Readonly<Record<string, unknown>>;
export type HotImporter = (
  specifier: string,
  options?: ImportCallOptions,
) => Promise<HotNamespace | null>;
export interface HotFactoryOptions {
  entries?: readonly string[];
  resolver?: HotSourceResolver;
  importModule?: HotImporter;
}
export interface HotPreparedFactory {
  run: (
    modules: readonly (HotNamespace | null)[],
    importModule: HotImporter,
  ) => Promise<HotNamespace>;
  imports: string[];
}
// Existing dynamic callers retain their compatibility default. Callers that
// provide T get a provider contract; loading code does not validate exports.
export type HotLoad = <T = any>(
  location: string,
  ancestors?: Set<string | null>,
) => Promise<T | null>;
