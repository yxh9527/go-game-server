import type { HotSource } from "../../shared/hot-import";

/** 可控的文件变更通知；加载、校验、并发淘汰和恢复走真实选择器。 */
export function hotSource(load: HotSource["load"]) {
  const listeners = new Set<Parameters<HotSource["watch"]>[0]>();
  let epoch = 0;
  const source: HotSource = { id: "base", load, watch(listener) { listeners.add(listener); } };
  return {
    source,
    async publish(id: string) {
      const batch = ++epoch;
      await Promise.all([...listeners].map(listener => listener(id, () => epoch === batch)));
    },
  };
}
