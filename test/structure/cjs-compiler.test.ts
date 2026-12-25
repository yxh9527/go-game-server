import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { EventEmitter, once } from "node:events";
import { createHash } from "node:crypto";
import type { compileCode } from "bytenode";
import { compileCjs, compileSyncCjs } from "../../scripts/compile-cjs";
import type { CjsManifest, CjsRuntime } from "../../scripts/cjs-types";
import { gameReleaseManifest, residentModules } from "../../scripts/game-release-graph";
import { createServiceRelease } from "../../shared/service-release";

const require = createRequire(import.meta.url);

async function bundle(sources: Record<string, string>, bytecode = false) {
  const compileBytecode: typeof compileCode | undefined = bytecode
    ? require("bytenode").compileCode
    : undefined;
  const extension = bytecode ? ".jsc" : ".js";
  const encode = (javascript: string) =>
    compileBytecode ? compileBytecode(Module.wrap(javascript)) : javascript;
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "gogame-cjs-")));
  const cleanup = () => fs.rm(directory, { recursive: true, force: true });
  try {
    await fs.writeFile(path.join(directory, "package.json"), '{"type":"commonjs"}');
    const shared = path.join(directory, "shared");
    await fs.mkdir(shared);
    const files = new Set(Object.keys(sources).map((file) => path.join(directory, file)));
    const modules = [];
    const resident = createHash("sha256");
    for (const file of Object.keys(sources).sort()) {
      const output = file.replace(/\.ts$/, extension);
      modules.push(output);
      const outputFile = path.join(directory, output);
      await fs.mkdir(path.dirname(outputFile), { recursive: true });
      const dependencies = new Set<string | null>();
      let javascript = compileCjs(sources[file], path.join(directory, file), {
        root: directory, files, bytecode, dependencies,
      });
      const hot = { file: output, digest: createHash("sha256").update(javascript).digest("hex"),
        dependencies: [...dependencies].filter(Boolean).map(name => name!.replace(/\.ts$/, extension)) };
      javascript += `\nmodule.exports.hot=${JSON.stringify(hot)};`;
      if (!file.startsWith("game-server/src/games/")) {
        resident.update(JSON.stringify([file, javascript]));
      }
      await fs.writeFile(outputFile, encode(javascript));
    }
    const manifest: CjsManifest = {
      modules,
      gameRelease: {
        version: 2, residentDigest: resident.digest("hex"),
        hotModules: modules.filter(file => file.startsWith("game-server/src/games/")),
        // These standalone loader fixtures allow arbitrary dynamic requests. Only a full
        // production build promises more precise fingerprints than the entire input set.
        fingerprints: Object.fromEntries(modules.filter((file) => /^game-server\/src\/games\/[^/]+\/index\.(js|jsc)$/.test(file))
          .map((file) => [file, createHash("sha256").update(JSON.stringify(sources)).digest("hex")])),
      },
      ...(bytecode && {
        bytecodeTarget: {
          node: process.versions.node,
          v8: process.versions.v8,
          platform: process.platform,
          arch: process.arch,
        },
      }),
    };
    await fs.writeFile(path.join(shared, "cjs-manifest.json"), JSON.stringify(manifest));
    const hotSource = new URL("../../shared/hot-import.ts", import.meta.url);
    await fs.writeFile(path.join(shared, "hot-import" + extension),
      encode(compileSyncCjs(await fs.readFile(hotSource, "utf8"), hotSource.pathname)));
    await fs.mkdir(path.join(directory, "node_modules"));
    await fs.symlink(path.dirname(require.resolve("chokidar")), path.join(directory, "node_modules/chokidar"), "junction");
    if (bytecode) await fs.symlink(path.resolve(path.dirname(require.resolve("bytenode")), ".."),
      path.join(directory, "node_modules/bytenode"), "junction");
    const runtimeSource = new URL("../../scripts/cjs-runtime.ts", import.meta.url);
    const runtimeFile = path.join(shared, "cjs-runtime" + extension);
    await fs.writeFile(
      runtimeFile,
      encode(compileSyncCjs(await fs.readFile(runtimeSource, "utf8"), runtimeSource.pathname)),
    );
    const typesSource = new URL("../../scripts/cjs-types.ts", import.meta.url);
    await fs.writeFile(path.join(shared, "cjs-types" + extension),
      encode(compileSyncCjs(await fs.readFile(typesSource, "utf8"), typesSource.pathname)));
    return { directory, cleanup, manifest, runtimeFile };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function fixture(sources: Record<string, string>, bytecode = false) {
  const { directory, cleanup, runtimeFile } = await bundle(sources, bytecode);
  try {
    const cjs = require(runtimeFile) as CjsRuntime;
    return { directory, cleanup, load: (file: string) => cjs.load(path.join(directory, file)) };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

test("compiled static and dynamic imports share a live namespace after top-level await", async (t) => {
  const { directory, cleanup, load } = await fixture({
    "entry.ts": `
      import { current, update } from "./dependency";
      export { update };
      export const observe = () => ({ current });
      export const shadow = (current: number) => current;
      export const lazy = () => import("./lazy");
      export const globalRelative = () => globalThis.importEx("./lazy");
      export const specifierLabel = "./dependency.ts";
      export const location = import.meta.url;
      export const external = () => import("./data.json", { with: { type: "json" } });
      // This module is intentionally omitted from the production fixture.
      export async function developmentOnly(enabled: boolean) {
        return enabled ? import("./cache/absent") : null;
      }
    `,
    "dependency.ts": `
      export let current: number = await Promise.resolve(1);
      export const update = (next: number) => { current = next; };
    `,
    "lazy/index.ts": `
      export const dependency = await import("../dependency");
      export const location = import.meta.url;
    `,
  });
  t.after(cleanup);
  const asset = path.join(directory, "data.json");
  await fs.writeFile(asset, '{"value":23}');
  const entry = (await load("entry.js")) as {
    observe(): { current: number };
    update(value: number): void;
    shadow(value: number): number;
    lazy(): Promise<{ dependency: unknown; location: string }>;
    globalRelative(): Promise<unknown>;
    external(): Promise<{ default: unknown }>;
    specifierLabel: string;
    location: string;
    developmentOnly(enabled: boolean): Promise<null>;
  };
  assert.deepEqual(entry.observe(), { current: 1 });
  entry.update(7);
  assert.deepEqual(entry.observe(), { current: 7 });
  assert.equal(entry.shadow(11), 11);
  assert.equal(entry.specifierLabel, "./dependency.ts");
  assert.equal(entry.location, pathToFileURL(path.join(directory, "entry.js")).href);
  const [lazy, sameLazy] = await Promise.all([entry.lazy(), entry.lazy()]);
  assert.equal(lazy, sameLazy);
  assert.equal(await entry.globalRelative(), lazy);
  assert.equal(lazy.dependency, await load("dependency.js"));
  assert.equal(lazy.location, pathToFileURL(path.join(directory, "lazy/index.js")).href);
  assert.deepEqual((await entry.external()).default, { value: 23 });
  assert.equal(await entry.developmentOnly(false), null);
  await assert.rejects(entry.developmentOnly(true), { code: "ERR_MODULE_NOT_FOUND" });
});

test("global importEx from a JSC module resolves relative to that module", async (t) => {
  const { cleanup, load } = await fixture({
    "feature/entry.ts": `
      export const relative = () => globalThis.importEx("../shared/dependency.js");
      export const builtin = () => globalThis.importEx("node:path");
      export const dynamic = () => import("../shared/dependency");
    `,
    "shared/dependency.ts": `export const value = await Promise.resolve("bytecode");`,
  }, true);
  t.after(cleanup);
  const entry = (await load("feature/entry.jsc")) as {
    relative(): Promise<{ value: string }>;
    builtin(): Promise<typeof import("node:path")>;
    dynamic(): Promise<unknown>;
  };
  const result = await entry.relative();
  assert.equal(result.value, "bytecode");
  assert.equal(result, await entry.dynamic());
  assert.equal((await entry.builtin()).basename("/server/entry.jsc"), "entry.jsc");
});

test("compiled async import cycles reject rather than hanging", { timeout: 2000 }, async (t) => {
  const { cleanup, load } = await fixture({
    "first.ts": `import "./second"; export const first = 1;`,
    "second.ts": `await import("./first"); export const second = 2;`,
  });
  t.after(cleanup);
  const results = await Promise.allSettled([load("first.js"), load("second.js")]);
  for (const result of results) {
    if (result.status !== "rejected") assert.fail("cyclic import unexpectedly resolved");
    assert.match(String(result.reason), /Cyclic async CommonJS import/);
  }
});

test("release graph follows re-exports, scoped and lazy imports; resident reverse imports cannot be hot-published", () => {
  const dir = "game-server/src/games/";
  const a = dir + "a/index.ts", b = dir + "b/index.ts", c = dir + "c/index.ts";
  const helper = dir + "a/helper.ts", rules = dir + "a/rules.ts", types = dir + "a/types.ts";
  const resident = "shared/reader.ts", catalog = dir + "catalog.ts";
  function analyze(overrides: Record<string, string> = {}) {
    const input = {
      [a]: `export * from './helper';`, [b]: `export const read = () => import('../a/helper.js');`,
      [c]: `import type { Rule } from '../a/types'; export const version = 3;`,
      [helper]: `export const read = () => globalThis.importEx('./rules');`,
      [rules]: `export const rate = 1;`, [types]: `export type Rule = number;`,
      [resident]: `import '../game-server/src/games/catalog';`,
      [catalog]: `export const load = () => Promise.all([import('./a'), import('./b'), import('./c')]);`,
      ...overrides,
    };
    const root = process.cwd(), files = new Set(Object.keys(input).map((file) => path.join(root, file)));
    const hashes = new Map<string, string>(), edges = new Map<string, Set<string | null>>();
    for (const [file, source] of Object.entries(input)) {
      const dependencies = new Set<string | null>();
      hashes.set(file, createHash("sha256").update(compileCjs(source, path.join(root, file), { root, files, dependencies })).digest("hex"));
      edges.set(file, dependencies);
    }
    return gameReleaseManifest(hashes, edges, [resident, catalog], ".js");
  }
  const base = analyze(), changed = analyze({ [rules]: `export const rate = 2;` });
  assert.equal(base.residentDigest, changed.residentDigest);
  assert.deepEqual(Object.keys(changed.fingerprints).filter((key) => base.fingerprints[key] !== changed.fingerprints[key]).sort(),
    [a, b].map((key) => key.replace(/\.ts$/, ".js")));
  assert.deepEqual(analyze({ [types]: `export type Rule = string;` }), base);
  const reverse = { [resident]: `import '../game-server/src/games/a/helper';` };
  assert.notEqual(analyze(reverse).residentDigest, analyze({ ...reverse, [rules]: `export const rate = 3;` }).residentDigest);
  const hall = "hall/src/room-population-config.ts";
  const crossService = { [helper]: `export { cap } from '../../../../hall/src/room-population-config';`, [hall]: `export const cap = 1;` };
  assert.notEqual(analyze(crossService).residentDigest, analyze({ ...crossService, [hall]: `export const cap = 2;` }).residentDigest);
  assert.equal(base.residentDigest, analyze({ [hall]: `export const cap = 2;` }).residentDigest);
  assert.notEqual(base.residentDigest, analyze({ [catalog]: `export const load = () => [];` }).residentDigest);
  for (const source of [`export const read = (p) => import(p);`, `export const read = () => globalThis.importEx('./missing');`]) {
    assert.throws(() => analyze({ [helper]: source }), /Cannot determine runtime import|Unresolved production dependency/);
  }
});

test("game-only shared helpers propagate to their consumers unless a resident also holds them", () => {
  const catalog = "game-server/src/games/catalog.ts";
  const a = "game-server/src/games/a/index.ts", b = "game-server/src/games/b/index.ts";
  const format = "shared/format.ts", rules = "shared/rules.ts", connection = "shared/rpc/client.ts";
  const edges = new Map([[catalog, new Set([a, b])], [a, new Set([format])], [b, new Set([connection])],
    [format, new Set([rules])], [rules, new Set<string>()], [connection, new Set<string>()]]);
  const hashes = new Map([...edges.keys()].map(file => [file, file]));
  function graph(value: string) {
    hashes.set(rules, value);
    const fixed = residentModules(hashes, edges);
    return gameReleaseManifest(hashes, edges, [...hashes.keys()].filter(file => fixed.has(file)), ".jsc");
  }
  const first = graph("v1"), second = graph("v2");
  assert.equal(first.residentDigest, second.residentDigest);
  assert.ok(second.hotModules.includes("shared/rules.jsc"));
  const changed = Object.keys(second.fingerprints).filter(file => first.fingerprints[file] !== second.fingerprints[file]);
  assert.deepEqual(changed, ["game-server/src/games/a/index.jsc"]);
  edges.get(connection)!.add(rules);
  const pinned = graph("v1");
  assert.ok(!pinned.hotModules.includes("shared/rules.jsc"));
  assert.notEqual(pinned.residentDigest, graph("v2").residentDigest);
});

for (const bytecode of [false, true]) {
  const suffix = bytecode ? "jsc" : "js";
  const prefix = "game-server/src/games/";
  const catalog = prefix + "catalog.ts";
  const core = "game-server/src/core/singleton.ts";
  const shared = "shared/singleton.ts";

  function sources(version: string): Record<string, string> {
    return {
      [catalog]: `
        import { version } from "./version";
        import * as core from "../core/singleton";
        import * as shared from "../../../shared/singleton";
        export { version, core, shared };
        export const location = import.meta.url;
        export const lazy = () => import("./lazy");
        export const legacy = () => globalThis.importEx("./lazy");
        export const builtin = () => global.importEx("node:path");
        export const shadowed = (globalThis: { tag: string; importEx(): string }) => globalThis.importEx();
        export const native = () => import("fixture-native");
        export const missing = (parent: string) => globalThis["importEx"]("./base-only", undefined, parent);
      `,
      [prefix + "version.ts"]: `export const version = await Promise.resolve(${JSON.stringify(version)});`,
      [prefix + "lazy/index.ts"]: `export { version } from "../version";`,
      [core]: `export const state = { value: 0 };`,
      [shared]: `export const state = { value: 0 };`,
    };
  }

  test(`production ${suffix} releases isolate games while reusing resident singletons`, async (t) => {
    const base = await fixture({
      ...sources("base"),
      [prefix + "base-only.ts"]: `export const version = "base-only";`,
    }, bytecode);
    const source = globalThis.hotSource!(catalog);
    t.after(async () => {
      await source.close?.();
      await base.cleanup();
    });
    const v2 = await bundle(sources("second"), bytecode);
    t.after(v2.cleanup);
    // 等长覆盖也必须执行新版，不能复用上一份 V8 脚本。
    const v3 = await bundle(sources("third!"), bytecode);
    t.after(v3.cleanup);
    const native = path.join(base.directory, "node_modules/fixture-native");
    await fs.mkdir(native, { recursive: true });
    await fs.writeFile(path.join(native, "package.json"), '{"main":"index.cjs"}');
    await fs.writeFile(path.join(native, "index.cjs"), 'module.exports = { from: "base" };');

    type Catalog = {
      version: string;
      core: { state: { value: number } };
      shared: { state: { value: number } };
      location: string;
      lazy(): Promise<{ version: string }>;
      legacy(): Promise<{ version: string }>;
      builtin(): Promise<{ basename: typeof path.basename }>;
      native(): Promise<{ default: { from: string } }>;
      missing(parent: string): Promise<{ version: string }>;
      shadowed(value: { tag: string; importEx(): string }): string;
    };
    const original = (await base.load(prefix + "catalog." + suffix)) as Catalog;
    const importEx = globalThis.importEx;
    const events = new EventEmitter();
    const service = createServiceRelease(catalog, original, value => value as Catalog, {
      source,
      onChange: () => events.emit("changed"),
    });
    async function replace(directory: string) {
      const file = prefix + "version." + suffix;
      // 实际目录通知与防抖都采用系统时钟；只等切换事件，定时器仅限时。
      const wait = new AbortController();
      const timer = setTimeout(() => wait.abort(), 6000);
      try {
        const changed = once(events, "changed", { signal: wait.signal });
        await fs.copyFile(path.join(directory, file), path.join(base.directory, file));
        await changed;
        return service.current();
      } finally {
        clearTimeout(timer);
      }
    }
    const second = await replace(v2.directory);
    original.core.state.value = 42;
    second.shared.state.value = 13;
    const third = await replace(v3.directory);

    assert.deepEqual([original.version, second.version, third.version], ["base", "second", "third!"]);
    assert.equal(second.location, original.location);
    assert.equal(third.core, original.core);
    assert.equal(second.core.state.value, 42);
    assert.equal(second.shared, original.shared);
    assert.equal(third.shared.state.value, 13);
    assert.equal((await third.lazy()).version, "third!");
    const olderLazy = await second.legacy();
    assert.equal(olderLazy.version, "second");
    assert.equal(olderLazy, await second.lazy());
    assert.equal((await original.legacy()).version, "base");
    assert.equal((await second.builtin()).basename("/fixture/game"), "game");
    assert.equal(second.shadowed({ tag: "ordinary receiver", importEx() { return this.tag; } }), "ordinary receiver");
    assert.equal((await third.native()).default.from, "base");
    assert.equal((await original.missing(original.location)).version, "base-only");
    assert.equal(await third.missing(original.location), await original.missing(original.location));
    await assert.rejects(service.forId("unknown"), /Unavailable/);
    assert.equal(globalThis.importEx, importEx);
  });

  test(`production ${suffix} rejects malformed startup manifests before running any business module`, async t => {
    const invalid = await bundle({ ...sources("invalid"), [catalog]: `throw new Error("business evaluated");` }, bytecode);
    t.after(invalid.cleanup);
    const file = path.join(invalid.directory, "shared/cjs-manifest.json");
    for (const modules of [["../catalog." + suffix], [...invalid.manifest.modules, "missing/index." + suffix, "missing/index." + suffix]]) {
      await fs.writeFile(file, JSON.stringify({ ...invalid.manifest, modules }));
      delete require.cache[file];
      assert.throws(() => require(invalid.runtimeFile), /Invalid boot manifest/);
    }
  });
}
