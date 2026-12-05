export type ImportEx = <T = unknown>(
  specifier: string | URL,
  options?: ImportCallOptions,
  parentFile?: string,
) => Promise<T>;

export type LoadGameRelease = <T = unknown>(absoluteReleaseDirectory: string) => Promise<T>;

declare global {
  var importEx: ImportEx;
  var loadGameRelease: LoadGameRelease | undefined;
  var loadServiceRelease: ((directory: string, entry: string) => Promise<unknown>) | undefined;
}
