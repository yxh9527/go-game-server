import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createServiceRelease } from "../../shared/service-release";

test("an obsolete staged service never receives work; recovery selects the immutable original ID", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "service-admission-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const select = async (id: string) => {
    await writeFile(path.join(directory, "next"), id);
    await rename(path.join(directory, "next"), path.join(directory, "active"));
  };
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  const loads: string[] = [];
  const service = createServiceRelease("match/src/business.ts", { rules: "A" }, module => ({ rules: String(module) }), {
    directory,
    async load(dir) {
      const id = path.basename(dir);
      loads.push(id);
      if (id === "B") { entered.resolve(); await resume.promise; }
      if (id === "missing") throw Error("no immutable version");
      return id;
    },
  });
  await select("B");
  const pending = service.currentSelection();
  await entered.promise;
  await select("C");
  const duplicate = service.current();
  resume.resolve();
  const published = await pending;
  assert.equal(published.id, "C");
  assert.deepEqual(published.value, { rules: "C" });
  assert.equal(await duplicate, published.value);
  await select("base");
  assert.equal((await service.current()).rules, "A");
  assert.equal(await service.forId("C"), published.value);
  assert.deepEqual(loads, ["B", "C"]);
  await assert.rejects(service.forId("../C"), /Invalid release ID/);
  await assert.rejects(service.forId("missing"), /no immutable version/);
});
