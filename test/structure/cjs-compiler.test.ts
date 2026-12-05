import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import type { compileCode } from "bytenode";
import { compileCjs, compileSyncCjs } from "../../scripts/compile-cjs";
import type { CjsManifest, CjsRuntime } from "../../scripts/cjs-types";
import { gameReleaseManifest } from "../../scripts/game-release-graph";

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
      const javascript = compileCjs(sources[file], path.join(directory, file), {
        root: directory, files, bytecode,
      });
      if (!file.startsWith("game-server/src/games/")) {
        resident.update(JSON.stringify([file, javascript]));
      }
      await fs.writeFile(outputFile, encode(javascript));
    }
    const manifest: CjsManifest = {
      modules,
      gameRelease: {
        version: 2, residentDigest: resident.digest("hex"),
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
    t.after(base.cleanup);
    const v2 = await bundle(sources("second"), bytecode);
    t.after(v2.cleanup);
    const v3 = await bundle(sources("third"), bytecode);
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
    const loadRelease = globalThis.loadGameRelease!;
    const importEx = globalThis.importEx;
    const second = await loadRelease<Catalog>(v2.directory);
    original.core.state.value = 42;
    second.shared.state.value = 13;
    const third = await loadRelease<Catalog>(v3.directory);

    assert.deepEqual([original.version, second.version, third.version], ["base", "second", "third"]);
    assert.equal(second.location, pathToFileURL(path.join(v2.directory, prefix, "catalog." + suffix)).href);
    assert.equal(third.core, original.core);
    assert.equal(second.core.state.value, 42);
    assert.equal(second.shared, original.shared);
    assert.equal(third.shared.state.value, 13);
    assert.equal((await third.lazy()).version, "third");
    const olderLazy = await second.legacy();
    assert.equal(olderLazy.version, "second");
    assert.equal(olderLazy, await second.lazy());
    assert.equal((await original.legacy()).version, "base");
    assert.equal((await second.builtin()).basename("/fixture/game"), "game");
    assert.equal(second.shadowed({ tag: "ordinary receiver", importEx() { return this.tag; } }), "ordinary receiver");
    assert.equal((await third.native()).default.from, "base");
    assert.equal((await original.missing(original.location)).version, "base-only");
    await assert.rejects(third.missing(original.location), /missing a compiled module.*base-only/);
    assert.equal(globalThis.importEx, importEx);
  });

  test(`production ${suffix} rejects invalid releases before gameplay evaluation`, async (t) => {
    const base = await fixture(sources("base"), bytecode);
    t.after(base.cleanup);
    const loadRelease = globalThis.loadGameRelease!;
    const invalid = { ...sources("invalid"), [catalog]: `throw new Error("release evaluated");` };
    await assert.rejects(loadRelease(base.directory), /must differ from the base bundle/);
    await assert.rejects(loadRelease("relative/bundle"), /must be absolute/);

    for (const changed of [core, shared]) {
      const release = await bundle({ ...invalid, [changed]: `export const state = { value: 1 };` }, bytecode);
      t.after(release.cleanup);
      await assert.rejects(loadRelease(release.directory), /Incompatible game release resident modules/);
    }

    const wrongFormat = await bundle(invalid, !bytecode);
    t.after(wrongFormat.cleanup);
    await assert.rejects(loadRelease(wrongFormat.directory), /Incompatible game release runtime target/);

    const missing = await bundle(invalid, bytecode);
    t.after(missing.cleanup);
    await fs.unlink(path.join(missing.directory, prefix, "version." + suffix));
    await assert.rejects(loadRelease(missing.directory), { code: "ENOENT" });

    const malformed = await bundle(invalid, bytecode);
    t.after(malformed.cleanup);
    const manifest = path.join(malformed.directory, "shared/cjs-manifest.json");
    if (malformed.manifest.bytecodeTarget) {
      await fs.writeFile(manifest, JSON.stringify({
        ...malformed.manifest,
        bytecodeTarget: { ...malformed.manifest.bytecodeTarget, node: "0.0.0" },
      }));
      await assert.rejects(loadRelease(malformed.directory), /Incompatible game release runtime target/);
    }
    await fs.writeFile(manifest, JSON.stringify({ ...malformed.manifest, gameRelease: { ...malformed.manifest.gameRelease, fingerprints: {} } }));
    await assert.rejects(loadRelease(malformed.directory), /Invalid game release manifest/);
    const extra = prefix + "added/index." + suffix;
    await fs.writeFile(manifest, JSON.stringify({ ...malformed.manifest, modules: [...malformed.manifest.modules, extra],
      gameRelease: { ...malformed.manifest.gameRelease, fingerprints: { ...malformed.manifest.gameRelease.fingerprints, [extra]: "1".repeat(64) } } }));
    await assert.rejects(loadRelease(malformed.directory), /Incompatible game release entry set/);
    await fs.writeFile(manifest, JSON.stringify({ ...malformed.manifest, modules: ["../catalog." + suffix] }));
    await assert.rejects(loadRelease(malformed.directory), /Invalid game release manifest/);
  });

  test(`production ${suffix} watcher observes shared modules without reloading`, { timeout: 5000 }, async (t) => {
    const { directory, cleanup } = await fixture({
      "feature/boot.ts": `
        await import("../shared/nested/dependency");
        process.once("message", async () => {
          console.log((await globalThis.importEx("../shared/nested/dependency")).value);
          process.disconnect();
        });
        console.log("READY");
      `,
      "shared/nested/dependency.ts": `export const value = "ORIGINAL";`,
      "shared/nested/static/asset.ts": `export {};`,
      "static/asset.ts": `export {};`,
      "feature/outside.ts": `export {};`,
    }, bytecode);
    t.after(cleanup);

    const child = fork(path.join(directory, `feature/boot.${suffix}`), [], {
      cwd: os.tmpdir(),
      env: { ...process.env, GOGAME_IMPORT_WATCH_ROOT: path.join(directory, "shared") },
      execArgv: bytecode ? ["--require", require.resolve("bytenode")] : [],
      stdio: ["ignore", "pipe", "inherit", "ipc"],
    });
    t.signal.addEventListener("abort", () => child.kill());
    t.after(() => child.kill());
    const closed = once(child, "close");
    const lines = createInterface({ input: child.stdout! });
    const seen: string[] = [];
    lines.on("line", (line) => seen.push(line));
    const output = lines[Symbol.asyncIterator]();
    assert.equal((await output.next()).value, "READY");

    for (const file of [
      "static/asset",
      "shared/nested/static/asset",
      "feature/outside",
      "shared/nested/unlisted",
    ]) {
      await fs.writeFile(path.join(directory, `${file}.${suffix}`), "ignored");
    }
    const replacement = path.join(directory, "shared/nested/replacement.tmp");
    await fs.writeFile(replacement, "not a loadable module");
    const dependency = path.join("nested", `dependency.${suffix}`);
    await fs.rename(replacement, path.join(directory, "shared", dependency));

    const notice = (await output.next()).value;
    assert.ok(notice?.startsWith("[importEx] ") && notice.endsWith(`: ${dependency}`), notice);
    child.send("check cache");
    assert.deepEqual(await closed, [0, null]);
    assert.ok(seen.includes("ORIGINAL"));
    assert.ok(
      seen.filter((line) => line.startsWith("[importEx] ")).every((line) => line.endsWith(`: ${dependency}`)),
      seen.join("\n"),
    );
  });
}
