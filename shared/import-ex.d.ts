import type { HotSource } from "./hot-import";

export type ImportEx = <T = unknown>(
  specifier: string | URL,
  options?: ImportCallOptions,
  parentFile?: string,
) => Promise<T>;

declare global {
  var importEx: ImportEx;
  var hotSource: ((entry: string) => HotSource) | undefined;
}
