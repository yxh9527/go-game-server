import { watch, type FSWatcher } from "chokidar";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CjsDefinition } from "../scripts/cjs-types";

export interface HotSource {
  id: string;
  load(id: string): Promise<unknown>;
  watch(listener: (id: string, current: () => boolean) => Promise<void>): void;
  close?(): Promise<void>;
}

interface HotOptions {
  root: string;
  entry: string;
  files: string[];
  residentDigest: string;
  original(file: string): CjsDefinition;
  decode(file: string, bytes: Buffer, hash: string): CjsDefinition;
  evaluate(definitions: Map<string, CjsDefinition>, fingerprints: Record<string, string>): Promise<unknown>;
}

const digest = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");

/** 仅用于生产 JS/JSC。监听目录以兼容原地覆盖和原子替换，不轮询、不写快照文件。 */
export function createHotSource(options: HotOptions): HotSource {
  const { root, entry, residentDigest } = options;
  const files = [...options.files].sort();
  const paths = new Map(files.map(name => [path.join(root, name), name]));
  const parents = new Map<string, Set<string>>();
  const original = new Map<string, CjsDefinition>();
  const definitions = new Map<string, CjsDefinition>();
  const hashes = new Map<string, string>();
  const content = new Map<string, string>();
  function accept(name: string, definition: CjsDefinition, raw: string) {
    const meta = definition.hot;
    if (!meta || meta.file !== name || !/^[a-f0-9]{64}$/.test(meta.digest) || typeof definition.execute !== "function")
      throw new Error(`Invalid hot module: ${name}`);
    const previous = original.get(name)?.hot;
    if (previous && JSON.stringify(previous.dependencies) !== JSON.stringify(meta.dependencies))
      throw new Error(`Dependency changes require maintenance: ${name}`);
    content.set(name, raw);
    // V8 重编相同内容时字节码也可能不同；只以编译前工厂指纹决定是否换版。
    hashes.set(name, name.endsWith(".jsc") ? meta.digest : raw);
    definitions.set(name, definition);
  }
  for (const [file, name] of paths) {
    const definition = options.original(file);
    accept(name, definition, digest(readFileSync(file)));
    original.set(name, definition);
    for (const dependency of definition.hot!.dependencies) {
      let consumers = parents.get(dependency);
      if (!consumers) parents.set(dependency, consumers = new Set());
      consumers.add(name);
    }
  }
  const initial = new Map(hashes);
  const id = digest(JSON.stringify([entry, residentDigest, [...initial]]));
  let latest = id;
  const pending = new Set<string>();
  const listeners = new Set<Parameters<HotSource["watch"]>[0]>();
  let epoch = 0;
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;

  async function flush() {
    const batch = epoch;
    try {
      // 任何文件未写完都不提交；下次文件通知会重新检查整个未完成批次。
      // 合批通知可能丢掉同批的回滚事件，也检查此前相对启动包已改变的文件。
      for (const [name, hash] of hashes) if (initial.get(name) !== hash) pending.add(name);
      for (const name of pending) {
        const file = path.join(root, name);
        if (!lstatSync(file).isFile()) throw new Error(`Not a regular file: ${name}`);
        const bytes = readFileSync(file);
        const raw = digest(bytes);
        if (content.get(name) !== raw) accept(name, options.decode(file, bytes, raw), raw);
      }
      latest = digest(JSON.stringify([entry, residentDigest, [...hashes]]));
      pending.clear();
      await Promise.all([...listeners].map(listener => listener(latest, () => batch === epoch)));
    } catch (error) {
      console.warn(`[hot-import] ${entry}: keeping previous handlers`, error);
    }
  }
  function changed(file: string) {
    const name = paths.get(path.resolve(file));
    if (!name) return;
    pending.add(name);
    epoch++;
    clearTimeout(timer);
    timer = setTimeout(flush, 1500).unref();
  }
  return {
    id,
    async close() {
      epoch++;
      clearTimeout(timer);
      listeners.clear();
      await watcher?.close();
    },
    watch(listener) {
      listeners.add(listener);
      if (listeners.size > 1) {
        const batch = epoch;
        if (latest !== id) void listener(latest, () => epoch === batch);
        return;
      }
      const dirs = new Set([...paths.keys()].map(file => path.dirname(file)));
      watcher = watch([...dirs], { depth: 0, persistent: false, ignoreInitial: true, followSymlinks: false })
        .on("add", changed).on("change", changed).on("unlink", changed)
        // 原子替换后旧 inode 可能不再发事件；同时接收父目录通知，合并到同一批。
        .on("raw", (_event, name, details) => {
          if (!name || !details || typeof details !== "object" || !("watchedPath" in details)) return;
          const dir = details.watchedPath;
          if (typeof dir === "string" && dirs.has(dir)) changed(path.join(dir, name));
        })
        .on("error", error => console.error(`[hot-import] ${entry}: watcher failed`, error))
        .once("ready", () => {
          // 补齐启动到订阅就绪的窗口，不在请求路径中读盘。
          for (const [file, name] of paths) {
            try {
              if (content.get(name) !== digest(readFileSync(file))) changed(file);
            } catch {
              changed(file);
            }
          }
        });
    },
    async load(requested) {
      if (requested !== latest) throw new Error(`Unavailable ${entry} version: ${requested}`);
      const affected = new Set(files.filter(file => hashes.get(file) !== initial.get(file)));
      for (const child of affected) for (const parent of parents.get(child) ?? []) affected.add(parent);
      const fingerprints: Record<string, string> = {};
      for (const file of affected) {
        if (!/^game-server\/src\/games\/[^/]+\/index\.jsc?$/.test(file)) continue;
        const closure = new Set([file]);
        for (const dependency of closure) {
          for (const target of original.get(dependency)!.hot!.dependencies) if (hashes.has(target)) closure.add(target);
        }
        fingerprints[file] = digest(JSON.stringify([...closure].map(name => [name, hashes.get(name)])));
      }
      // 本批保留独立的工厂引用，下一批覆盖不会改变旧请求的延迟 import。
      const selected = new Map<string, CjsDefinition>();
      for (const name of affected) selected.set(path.join(root, name), definitions.get(name)!);
      return options.evaluate(selected, fingerprints);
    },
  };
}
