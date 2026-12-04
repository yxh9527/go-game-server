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
import { compileCjs, compileSyncCjs } from "../../scripts/compile-cjs";
import type { CjsManifest, CjsRuntime } from "../../scripts/cjs-types";

const require = createRequire(import.meta.url);

async function fixture(sources: Record<string, string>, bytecode = false) {
  const compileBytecode: typeof import("bytenode").compileCode | undefined = bytecode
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
    for (const [file, source] of Object.entries(sources)) {
      const output = file.replace(/\.ts$/, extension);
      modules.push(output);
      const outputFile = path.join(directory, output);
      await fs.mkdir(path.dirname(outputFile), { recursive: true });
      await fs.writeFile(
        outputFile,
        encode(compileCjs(source, path.join(directory, file), { root: directory, files, bytecode })),
      );
    }
    const manifest: CjsManifest = {
      modules,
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
