export function rel<T = any>(metaUrl: string, spec: string, version: string | number): Promise<T> {
  const url = new URL(spec, metaUrl);
  url.searchParams.set("v", String(version || 0));
  return import(url.href);
}
