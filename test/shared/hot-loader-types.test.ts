import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHotResolver } from "../../shared/hot-loader.ts";
import { createCollectibleEntryLoader } from "../../shared/hot-entry-factory.ts";
import { applySourceEdits } from "../../shared/hot-source-pins.ts";
import type {
  HotFactoryOptions,
  HotResolverOptions,
  HotSourceEdit,
  HotLoad,
} from "../../shared/hot-loader-types.ts";

test("hot loader contracts constrain source edits, resolver configuration and explicitly typed module exports", () => {
  const verify = (
    resolver: HotResolverOptions,
    factory: HotFactoryOptions,
    load: HotLoad,
  ): void => {
    // @ts-expect-error Watched roots contain filesystem paths.
    resolver.directories = [42];
    // @ts-expect-error Source providers must return source text.
    factory.resolver = { resolve: (specifier) => ({ url: specifier }), readSource: () => 42 };
    // @ts-expect-error A source edit contains replacement text.
    const edit: HotSourceEdit = { start: 0, end: 1, text: 42 };
    void edit;
    const exports = load<{ value: number }>("file:///fixture.ts");
    void exports.then((module) => {
      if (module) {
        const value: number = module.value;
        void value;
        // @ts-expect-error Explicit module contracts reject unknown exports.
        void module.missing;
      }
    });
  };
  void verify;
  assert.equal(applySourceEdits("original", [{ start: 0, end: 8, text: "typed" }]), "typed");
});

test("typed factory loads coalesce evaluation and retain old accepted work, resident ownership and static dependency versions", async () => {
  const root = fs.mkdtempSync(
    fileURLToPath(new URL("../../cache/hot-typed-factory-", import.meta.url)),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const owner = {
    calls: 0,
    wait(): Promise<void> {
      this.calls++;
      return gate;
    },
  };
  interface Entry {
    entryVersion: number;
    originalOwner: typeof owner;
    pending: Promise<{ value: number; entryVersion: number; owner: typeof owner }>;
  }
  try {
    const entry = path.join(root, "entry.ts"),
      child = path.join(root, "child.ts");
    const write = (revision: number): void => {
      fs.writeFileSync(child, "export const value:number=" + revision + ";");
      fs.writeFileSync(
        entry,
        "import {owner} from 'fixture:resident';import {value} from './child.ts';" +
          "export const entryVersion:number=" +
          revision +
          ";export const originalOwner=owner;" +
          "export const pending=owner.wait().then(()=>({value,entryVersion,owner}));",
      );
    };
    write(1);
    const resolver = createHotResolver({
      directories: [root],
      residentFiles: [],
      mode: () => "test",
    });
    const loader = createCollectibleEntryLoader({
      entries: [entry, child],
      resolver,
      importModule: async (specifier) => {
        assert.equal(specifier, "fixture:resident");
        return { owner };
      },
    });
    const location = (revision: number): string =>
      resolver.resolve(pathToFileURL(entry).href + "?v=typed-" + revision, {}, (specifier) => ({
        url: specifier,
      })).url;
    const firstURL = location(1),
      [first, coalesced] = await Promise.all([
        loader.load<Entry>(firstURL),
        loader.load<Entry>(firstURL),
      ]);
    assert.ok(first);
    assert.equal(first, coalesced);
    assert.equal(first.originalOwner, owner);
    assert.equal(owner.calls, 1);
    write(2);
    const next = await loader.load<Entry>(location(2));
    assert.ok(next);
    assert.notEqual(next, first);
    assert.equal(next.originalOwner, owner);
    assert.equal(owner.calls, 2);
    assert.equal(await loader.load<Entry>(firstURL), first);
    assert.equal(owner.calls, 2);
    release();
    assert.deepEqual(await first.pending, { value: 1, entryVersion: 1, owner });
    assert.deepEqual(await next.pending, { value: 2, entryVersion: 2, owner });
    assert.equal(loader.stats().compiledEntries, 4);
    assert.equal(loader.stats().pendingEntries, 0);
    assert.equal(loader.stats().dependencyWaits, 0);
  } finally {
    release();
    assert.equal(path.dirname(root), path.resolve("cache"));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
