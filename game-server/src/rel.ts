// The optional module type describes a reviewed literal import at its call site.
// Unmigrated callers retain the existing dynamic-module contract temporarily.
export function rel<T = any>(
  metaUrl: string,
  spec: string,
  version: string | number | undefined,
): Promise<T> {
  const url = new URL(spec, metaUrl);
  url.searchParams.set("v", String(version || 0));
  return import(url.href);
}
