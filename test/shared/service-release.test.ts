import assert from "node:assert/strict";
import test from "node:test";
import { createServiceRelease } from "../../shared/service-release";
import { hotSource } from "../fixtures/hot-source";

test("admission never waits for imports; obsolete candidates cannot replace the latest rules", async t => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  const loads: string[] = [];
  const { source, publish } = hotSource(async id => {
    loads.push(id);
    if (id === "B") { entered.resolve(); await resume.promise; }
    if (id === "missing") throw Error("missing snapshot");
    return id;
  });
  const service = createServiceRelease("match/src/business.ts", { rules: "A" }, module => ({ rules: String(module) }), { source });
  const pending = publish("B");
  await entered.promise;
  assert.equal(service.current().rules, "A");
  await publish("C");
  const published = service.currentSelection();
  resume.resolve();
  await pending;
  assert.equal(published.id, "C");
  assert.deepEqual(published.value, { rules: "C" });
  assert.equal(service.current(), published.value);
  await publish("base");
  assert.equal(service.current().rules, "A");
  assert.equal(await service.forId("C"), published.value);
  assert.deepEqual(loads, ["B", "C"]);
  await assert.rejects(service.forId("../C"), /Invalid release ID/);
  await assert.rejects(service.forId("missing"), /missing snapshot/);
});
