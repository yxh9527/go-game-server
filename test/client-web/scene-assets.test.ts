import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import { runInNewContext } from "node:vm";
import { createClientApp } from "../../hall/src/client/app";
import { sceneMetadataLoader } from "../../hall/src/client/scene-assets";

test("scene metadata keeps hashed paths, independent copies and native fallback", async () => {
  const url = "assets/resources/import/aa/aabbcc.12345.json";
  const context = {
    window: { __webHallEarly: {} },
    fetch: async () => ({ ok: true, json: () => ({ [url]: "[1,2]", invalid: "{" }) }),
  };
  const install = runInNewContext(sceneMetadataLoader + ";__useHallSceneFiles", context);
  let download;
  const fallback = [];
  install({
    _downloaders: {
      ".json": (key, options, done) => {
        fallback.push(key);
        done(null, "original");
      },
    },
    register(ext, handler) {
      assert.equal(ext, ".json");
      download = handler;
    },
  });
  function read(name: string) {
    return new Promise<any>((resolve, reject) =>
      download(name, {}, (e, value) => (e ? reject(e) : resolve(value))),
    );
  }
  assert.equal(await read(url), "original");
  await new Promise((resolve) => setImmediate(resolve));
  const first = await read(url);
  first[0] = 43;
  assert.equal((await read(url))[0], 1);
  for (const key of ["invalid", url + "?other", "https://example.invalid/" + url])
    assert.equal(await read(key), "original");
  assert.equal(fallback.length, 4);
});

test("metadata pack and gzipped scene imports preserve the original files", async (t) => {
  const server = http.createServer(createClientApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base =
    "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port + "/2.0.1279/";
  const pack = await fetch(base + "scene-metadata.json");
  assert.equal(pack.status, 200);
  assert.equal(pack.headers.get("content-encoding"), "gzip");
  const entries = (await pack.json()) as Record<string, string>;
  assert.ok(Object.keys(entries).length > 100);
  for (const [key, value] of Object.entries(entries).slice(0, 10)) {
    assert.match(key, /^assets\/[\w-]+\/import\/[a-f0-9]{2}\/[\w-]+\.[a-f0-9]+\.json$/);
    assert.equal(
      value,
      fs.readFileSync(new URL("../../static/client/2.0.1279/" + key, import.meta.url), "utf8"),
    );
  }
  const key = "assets/Holdem/import/0d/0d9838b81.97617.json";
  assert.equal(entries[key], undefined);
  const large = await fetch(base + key);
  const raw = await fetch(base + key, { headers: { "accept-encoding": "identity" } });
  assert.equal(large.status, 200);
  assert.equal(large.headers.get("content-encoding"), "gzip");
  assert.equal(raw.headers.get("content-encoding"), null);
  assert.match(large.headers.get("vary")!, /Accept-Encoding/i);
  assert.ok(
    Number(large.headers.get("content-length")) < Number(raw.headers.get("content-length")),
  );
  assert.equal(await large.text(), await raw.text());
  const missing = await fetch(base + "assets/Unknown/import/aa/aabbcc.12345.json");
  assert.equal(missing.status, 404);
});
