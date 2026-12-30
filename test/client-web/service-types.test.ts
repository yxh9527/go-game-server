import { runInNewContext } from "node:vm";
import { adaptClientStartup } from "../../hall/src/client/startup-response";
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs";
import { createClientApp } from "../../hall/src/client/app";
import { env, loadEnv } from "../../shared/rpc/env";
import type {
  ClientAppExports,
  ClientLanguageModule,
  ClientScriptAdapter,
} from "../../hall/src/client/types";
import * as actualScratchAdapter from "../../hall/src/client/scratch-multi-response";

test("hall asset contracts constrain HTTP entry modules and string resource adapters", () => {
  const adapter: ClientScriptAdapter = actualScratchAdapter.adaptScratchMultiResponse;
  const verify = (module: ClientAppExports, files: ClientLanguageModule): void => {
    // @ts-expect-error HTTP modules return an Express application.
    module.createClientApp = () => 100;
    // @ts-expect-error Discovered language indexes are filenames or null.
    files.index = 100;
    // @ts-expect-error Response adapters consume script strings.
    adapter({ source: "script" });
  };
  void verify;
  assert.equal(adapter("unrelated source"), "unrelated source");
});

test("client serves versioned and flat assets with browser adaptations and development CORS", async () => {
  const previous = env.config;
  loadEnv({ env: "dev" });
  const original = fs.readFileSync(
    new URL("../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
    "utf8",
  );
  let server: http.Server | undefined;
  try {
    const app = createClientApp();
    server = http.createServer(app);
    const listener = server;
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
    for (const route of ["/", "/2.0.1279/", "/2.0.1279/index.html"]) {
      const response = await fetch(origin + route);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(await response.text(), /<head>/);
    }
    const [versioned, flat] = await Promise.all(
      ["/2.0.1279/assets/main/index.88f4e.js", "/assets/main/index.88f4e.js"].map(async (route) => {
        const response = await fetch(origin + route);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
        return response.text();
      }),
    );
    assert.equal(versioned, flat);
    assert.notEqual(versioned, original);
    const preflight = await fetch(origin + "/2.0.1279/", {
      method: "OPTIONS",
      headers: { "access-control-request-headers": "X-Isolated" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-headers"), "X-Isolated");
    assert.equal(
      fs.readFileSync(
        new URL("../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
        "utf8",
      ),
      original,
    );
  } finally {
    server?.closeAllConnections();
    if (server?.listening) {
      const listener = server;
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
    loadEnv(previous);
  }
});

test("the hall iframe starts as soon as bundles load and direct launches retain their settings", () => {
  const file = new URL("../../static/client/2.0.1279/js/index.js", import.meta.url);
  const raw = fs.readFileSync(file, "utf8");
  const script = adaptClientStartup(raw);
  assert.notEqual(script, raw);
  assert.equal(adaptClientStartup(script), script);
  assert.equal(adaptClientStartup("other version"), "other version");
  const timer = script.match(/const Bt=window,Wn=[^;]+;/)![0];
  const limits = script.match(
    /cc\.sys\.isBrowser&&\(cc\.assetManager\.downloader\.maxConcurrency=.*?\);var d=s\.launchScene/,
  )![0];
  for (const hall of [true, false]) {
    const defaults = () => ({ maxConcurrency: 8, maxRequestsPerFrame: 8 });
    const assetManager = {
      downloader: defaults(),
      presets: { scene: defaults(), bundle: defaults() },
    };
    const minimum = runInNewContext(timer + limits + "; Wn", {
      window: hall ? { __webHallEarly: {} } : {},
      cc: { sys: { isBrowser: true }, assetManager },
      s: {},
    });
    assert.equal(minimum, hall ? 0 : 5000);
    assert.equal(assetManager.downloader.maxRequestsPerFrame, hall ? 16 : 4);
    assert.equal(assetManager.presets.scene.maxConcurrency, hall ? 16 : 8);
    assert.equal(assetManager.presets.bundle.maxRequestsPerFrame, hall ? 16 : 8);
  }
  assert.equal(fs.readFileSync(file, "utf8"), raw);
});

test("client startup scripts negotiate gzip with identical decoded bytes and correct cache variants", async (t) => {
  const server = http.createServer(createClientApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
  for (const path of ["js/index.js", "cocos2d-js-min.ff9f6.js", "assets/main/index.88f4e.js"]) {
    const [packed, plain] = await Promise.all([
      fetch(origin + "/2.0.1279/" + path, { headers: { "accept-encoding": "gzip" } }),
      fetch(origin + "/" + path, { headers: { "accept-encoding": "gzip;q=0, identity" } }),
    ]);
    assert.equal(packed.status, 200);
    assert.equal(plain.status, 200);
    assert.match(packed.headers.get("vary")!, /Accept-Encoding/i);
    assert.equal(packed.headers.get("content-encoding"), "gzip");
    assert.equal(plain.headers.get("content-encoding"), null);
    assert.ok(plain.headers.get("etag"));
    assert.equal(plain.headers.get("etag"), packed.headers.get("etag"));
    assert.ok(
      Number(packed.headers.get("content-length")) < Number(plain.headers.get("content-length")),
    );
    const decoded = await packed.text();
    assert.equal(decoded, await plain.text());
    if (path === "js/index.js") assert.ok(decoded.includes("Wn=Bt.__webHallEarly?0:5e3"));
  }
});
