import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { compileCjs } from "../../scripts/compile-cjs.ts";
import { stripTypeScriptTypes } from "node:module";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type {
  CjsCompileOptions,
  CjsRuntime,
  CjsManifest,
  ProductionBuildOptions,
} from "../../scripts/cjs-types.cts";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("CJS async factories preserve lazy dependency versions, top-level await and released graph collection", async () => {
  const directory = await fs.mkdtemp(path.join(root, ".tmp-cjs-compiler-"));
  try {
    await fs.mkdir(path.join(directory, "shared"));
    const parent = path.join(directory, "parent.js"),
      child = path.join(directory, "child.js"),
      binding = path.join(directory, "binding.js");
    const files = new Set<any>([parent, child, binding]);
    const write = async (file, source) =>
      fs.writeFile(
        file.replace(/\.js$/, ".cjs"),
        compileCjs(source, file, { root: directory, files }),
      );
    await write(
      child,
      "export const value = await Promise.resolve(1); export default function(){return value;}",
    );
    await write(binding, "export let current=1;export function set(value){current=value;}");
    await write(
      parent,
      'import {current,set} from "./binding.js";export const observe=()=>({current});export const update=value=>set(value);export const shadow=current=>current;export const read=async()=>{const child=await import("./child.js");return [child.value,child.default()];};export const location=import.meta.url;',
    );
    await fs.writeFile(
      path.join(directory, "shared/cjs-runtime.cjs"),
      stripTypeScriptTypes(await fs.readFile(path.join(root, "scripts/cjs-runtime.cts"), "utf8"), {
        mode: "strip",
      }),
    );
    await fs.writeFile(
      path.join(directory, "shared/cjs-manifest.json"),
      JSON.stringify({
        modules: ["parent.cjs", "child.cjs", "binding.cjs"],
        resident: [],
        collectible: ["parent.cjs", "child.cjs", "binding.cjs"],
        groups: {},
      }),
    );
    const result = spawnSync(
      process.execPath,
      ["--expose-gc", "test/fixtures/cjs-hot-smoke.cts", directory],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 30000,
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PASS_CJS_HOT/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("production CJS contracts constrain compilation inputs, manifest paths and compatibility module exports", () => {
  const verify = (
    runtime: CjsRuntime,
    options: CjsCompileOptions,
    build: ProductionBuildOptions,
  ): void => {
    // @ts-expect-error Compilation membership uses filesystem paths.
    options.files = new Set([42]);
    // @ts-expect-error Build output uses a filesystem path.
    build.outputDir = 42;
    // @ts-expect-error CJS manifests list module paths, not module objects.
    const manifest: CjsManifest = { modules: [{}], resident: [], collectible: [], groups: {} };
    void manifest;
    runtime.compatibility("hot-loader").installHotResolver().invalidate();
    // @ts-expect-error Compatibility exports depend on the requested module.
    runtime.compatibility("hot-loader").rel("file:///parent.cjs", "./child.cjs");
    void runtime.importHotModule<{ value: number }>("file:///parent.cjs").then((module) => {
      const value: number = module.value;
      void value;
      // @ts-expect-error Explicit module contracts reject missing exports.
      void module.missing;
    });
  };
  void verify;
  const compiled = compileCjs("export const value:number=1;", "/fixture/entry.ts", {
    root: "/fixture",
    files: new Set(["/fixture/entry.ts"]),
  });
  assert.match(compiled, /module\.exports=/);
  assert.doesNotMatch(compiled, /:number/);
});

test("real CJS runtime retains resident pending work across business replacement and cleans failed evaluations", async () => {
  const directory = await fs.mkdtemp(path.join(root, ".tmp-cjs-owner-")),
    require = createRequire(import.meta.url);
  const runtimeFile = path.join(directory, "shared/cjs-runtime.cjs");
  let release: (() => void) | undefined;
  try {
    await fs.mkdir(path.dirname(runtimeFile));
    const paths = ["parent", "child", "resident", "failed"].map((name) =>
        path.join(directory, name + ".ts"),
      ),
      files = new Set(paths);
    const write = async (name: string, source: string): Promise<void> => {
      const file = path.join(directory, name + ".ts");
      await fs.writeFile(
        file.replace(/\.ts$/, ".cjs"),
        compileCjs(source, file, { root: directory, files }),
      );
    };
    await write(
      "resident",
      [
        "export const owner={calls:0,tasks:new Map<string,Promise<void>>()};",
        "export let release:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});",
        "export function run(key:string){if(!owner.tasks.has(key)){owner.calls++;owner.tasks.set(key,gate.then(()=>{owner.tasks.delete(key);}));}return owner.tasks.get(key);}",
      ].join("\n"),
    );
    await write("child", "export const value:number=1;");
    await write(
      "parent",
      "import {owner,run} from './resident.ts';import {value} from './child.ts';export const task=run('accepted').then(()=>({value,owner}));export {owner};",
    );
    await write("failed", "throw Error('evaluation-refused');export const value:number=0;");
    const manifest: CjsManifest = {
      modules: ["parent.cjs", "child.cjs", "resident.cjs", "failed.cjs"],
      resident: ["resident.cjs"],
      collectible: ["parent.cjs", "child.cjs", "failed.cjs"],
      groups: {},
    };
    await fs.writeFile(path.join(directory, "shared/cjs-manifest.json"), JSON.stringify(manifest));
    await fs.writeFile(
      runtimeFile,
      stripTypeScriptTypes(await fs.readFile(path.join(root, "scripts/cjs-runtime.cts"), "utf8"), {
        mode: "strip",
      }),
    );
    const runtime = require(runtimeFile) as CjsRuntime,
      location = (name: string) => pathToFileURL(path.join(directory, name + ".cjs")).href;
    interface Owner {
      calls: number;
      tasks: Map<string, Promise<void>>;
    }
    interface Entry {
      owner: Owner;
      task: Promise<{ value: number; owner: Owner }>;
    }
    const [first, same] = await Promise.all([
      runtime.importHotModule<Entry>(location("parent")),
      runtime.importHotModule<Entry>(location("parent")),
    ]);
    assert.equal(first, same);
    assert.equal(first.owner.calls, 1);
    const accepted = first.owner.tasks.get("accepted");
    assert.ok(accepted);
    const resident = await runtime.importHotModule<{ owner: Owner; release(): void }>(
      location("resident"),
    );
    release = resident.release;
    await write("child", "export const value:number=2;");
    const next = await runtime.importHotModule<Entry>(location("parent"));
    assert.notEqual(next, first);
    assert.equal(next.owner, first.owner);
    assert.equal(next.owner.tasks.get("accepted"), accepted);
    assert.equal(next.owner.calls, 1);
    await fs.appendFile(path.join(directory, "resident.cjs"), "\ninvalid resident syntax");
    assert.equal(
      await runtime.importHotModule<Entry>(location("parent")),
      next,
      "resident edits must not fork its owner",
    );
    await assert.rejects(runtime.importHotModule(location("failed")), /evaluation-refused/);
    assert.equal(runtime.stats().pendingEntries, 0);
    assert.equal(runtime.stats().compileFailures, 1);
    await write("failed", "export const value:number=9;");
    assert.equal((await runtime.importHotModule<{ value: number }>(location("failed"))).value, 9);
    release();
    assert.deepEqual(await first.task, { value: 1, owner: first.owner });
    assert.deepEqual(await next.task, { value: 2, owner: first.owner });
    assert.equal(first.owner.tasks.size, 0);
    assert.equal(first.owner.calls, 1);
    assert.equal(runtime.stats().pendingEntries, 0);
  } finally {
    release?.();
    delete require.cache[runtimeFile];
    assert.equal(path.dirname(directory), path.resolve(root));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
