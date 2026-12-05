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
      gameRelease: { version: 1, residentDigest: resident.digest("hex") },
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
