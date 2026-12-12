import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs";
import { createClientApp } from "../../client-web/src/app";
import { env, loadEnv } from "../../shared/rpc/env";
import type {
  ClientAppExports,
  ClientServiceConfig,
  ClientLanguageModule,
  ClientScriptAdapter,
} from "../../client-web/src/types";
import * as actualScratchAdapter from "../../client-web/src/scratch-multi-response";

test("client service contracts constrain worker settings, HTTP entry modules and string resource adapters", () => {
  const adapter: ClientScriptAdapter = actualScratchAdapter.adaptScratchMultiResponse;
  const verify = (
    config: ClientServiceConfig,
    module: ClientAppExports,
    files: ClientLanguageModule,
  ): void => {
    // @ts-expect-error Configured listening ports use numeric values.
    config.client_web_port = "4000";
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
