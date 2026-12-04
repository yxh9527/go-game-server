const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const directory = path.resolve(process.argv[2]);
const runtime = require(path.join(directory, "shared/cjs-runtime.cjs"));
const parent = pathToFileURL(path.join(directory, "parent.cjs")).href;
const childFile = path.join(directory, "child.cjs");
const original = fs.readFileSync(childFile, "utf8");
const write = (value) =>
  fs.writeFileSync(childFile, original.replace("Promise.resolve(1)", `Promise.resolve(${value})`));

async function main() {
  let old = await runtime.importHotModule(parent);
  assert.deepEqual(old.observe(), { current: 1 });
  old.update(7);
  assert.deepEqual(
    old.observe(),
    { current: 7 },
    "named imports must remain live after initialization",
  );
  assert.equal(old.shadow(11), 11, "parameters must shadow imported bindings");
  write(2);
  let next = await runtime.importHotModule(parent);
  assert.notEqual(old, next);
  // Neither child was loaded before the edit. Old callers must retain their
  // original lazy code, not silently read the newly deployed file.
  assert.deepEqual(await old.read(), [1, 1]);
  assert.deepEqual(await next.read(), [2, 2]);
  assert.match(old.location, /parent\.cjs\?v=cjs-/);
  fs.writeFileSync(childFile, "invalid syntax");
  const invalid = await runtime.importHotModule(parent);
  await assert.rejects(invalid.read());
  assert.deepEqual(await next.read(), [2, 2]);
  old = null;
  next = null;

  const refs = [];
  for (let index = 3; index <= 30; index++) {
    write(index);
    const module = await runtime.importHotModule(parent);
    assert.deepEqual(await module.read(), [index, index]);
    refs.push(new WeakRef(module));
    await new Promise<any>((resolve: (value?: any) => void) => setImmediate(resolve));
  }
  for (let index = 0; index < 8; index++) {
    await new Promise<any>((resolve: (value?: any) => void) => setImmediate(resolve));
    global.gc();
  }
  assert.ok(
    refs.slice(0, -1).every((ref) => ref.deref() === undefined),
    "old CJS namespace graphs retained",
  );
  assert.equal(runtime.stats().activeEntries, 3);
  assert.equal(runtime.stats().pendingEntries, 0);
  console.log("PASS_CJS_HOT");
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
