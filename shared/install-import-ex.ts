import path from "node:path";
import { pathToFileURL } from "node:url";
import { getCallSites } from "node:util";

// Source mode uses native imports via tsx. Built bundles install their manifest loader first.
export function initializeImportEx(): void {
  globalThis.importEx ??= async function <T>(
    specifier: string | URL,
    options?: ImportCallOptions,
    parentFile?: string,
  ): Promise<T> {
    let request = String(specifier);
    if (path.isAbsolute(request)) request = pathToFileURL(request).href;
    if (/^\.{1,2}\//.test(request)) {
      const caller = parentFile ?? getCallSites(2)[1].scriptName;
      request = new URL(request, caller.startsWith("file:") ? caller : pathToFileURL(caller)).href;
    }
    return import(request, options) as Promise<T>;
  };
}
