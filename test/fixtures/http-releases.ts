import type { TestContext } from "node:test";
import { hotSource } from "./hot-source";

export function httpReleases(
  t: TestContext,
  load: (id: string, entry: string) => Promise<unknown>,
) {
  const previous = globalThis.hotSource;
  let publish: (id: string) => Promise<void>;
  globalThis.hotSource = (entry) => {
    const hot = hotSource((id) => load(id, entry));
    publish = hot.publish;
    return hot.source;
  };
  t.after(() => { globalThis.hotSource = previous; });
  return (id: string) => publish(id);
}
