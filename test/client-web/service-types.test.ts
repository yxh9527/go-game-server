import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { historyFixture } from "../fixtures/hot-history.mts";
import { env, loadEnv } from "../../shared/rpc/env.ts";
import type {
  ClientAppExports,
  ClientServiceConfig,
  ClientLanguageModule,
  ClientScriptAdapter,
} from "../../client-web/src/service-types.ts";
import type { HotWatchOptions } from "../../shared/hot-watch-types.ts";
import * as actualScratchAdapter from "../../client-web/src/scratch-multi-response.ts";

test("client service contracts constrain worker settings, HTTP entry modules and string resource adapters", () => {
  const adapter: ClientScriptAdapter = actualScratchAdapter.adaptScratchMultiResponse;
  const verify = (
    config: ClientServiceConfig,
    module: ClientAppExports,
    files: ClientLanguageModule,
    watch: HotWatchOptions<ClientAppExports>,
  ): void => {
    // @ts-expect-error Configured listening ports use numeric values.
    config.client_web_port = "4000";
    // @ts-expect-error HTTP modules return an Express application.
    module.createClientApp = () => 100;
    // @ts-expect-error Discovered language indexes are filenames or null.
    files.index = 100;
    // @ts-expect-error File-watch callbacks receive the concrete entry exports.
    watch.onReload({ createClientApp: () => 100 }, "version", "source");
    // @ts-expect-error Response adapters consume script strings.
    adapter({ source: "script" });
  };
  void verify;
  assert.equal(adapter("unrelated source"), "unrelated source");
});

test("real client app replacement retains the HTTP listener while new and retained old apps serve the original asset routes", async () => {
  const previous = env.config;
  loadEnv({ env: "dev" });
  const hot = historyFixture([
    fileURLToPath(new URL("../../client-web/src/app.ts", import.meta.url)),
  ]);
  const staticRoot = fileURLToPath(new URL("../../static", import.meta.url));
  const original = fs.readFileSync(
    new URL("../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url),
    "utf8",
  );
  let active!: ReturnType<ClientAppExports["createClientApp"]>;
  const server = http.createServer((request, response) => active(request, response));
  try {
    // Fixture-only paths retain the real resource root. Production source and
    // downloaded client files are never rewritten by this test.
    const source = hot.sources[0] as (typeof hot.sources)[number] & { source: string };
    source.source = source.source
      .replace('path.resolve(here, "../../static")', JSON.stringify(staticRoot))
      .replace(".send(html);", ".send(html+'<!--client-version-'+hotTestRevision+'-->');");
    hot.write(0);
    const first: ClientAppExports = await hot.load(0, 0);
    active = first.createClientApp();
    const oldApp = active;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
    const before = await fetch(origin + "/2.0.1279/");
    assert.equal(before.status, 200);
    assert.match(await before.text(), /<!--client-version-0-->/);
    hot.write(1);
    const next: ClientAppExports = await hot.load(0, 1);
    assert.notEqual(first.createClientApp, next.createClientApp);
    active = next.createClientApp();
    for (const route of ["/", "/2.0.1279/", "/2.0.1279/index.html"]) {
      const response = await fetch(origin + route);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(await response.text(), /<!--client-version-1-->/);
    }
    const [versioned, flat] = await Promise.all(
      ["/2.0.1279/assets/main/index.88f4e.js", "/assets/main/index.88f4e.js"].map(async (route) => {
        const response = await fetch(origin + route);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        return response.text();
      }),
    );
    assert.equal(versioned, flat);
    assert.notEqual(versioned, original);
    active = oldApp;
    assert.match(await (await fetch(origin + "/")).text(), /<!--client-version-0-->/);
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
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    hot.close();
    loadEnv(previous);
  }
});
