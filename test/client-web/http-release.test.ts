import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createClientApp } from "../../client-web/src/app";
import { createHttpHandlers } from "../../client-web/src/http-handlers";
import { env } from "../../shared/rpc/env";
import { httpReleases } from "../fixtures/http-releases";

test("a held client request keeps its adapter while new requests switch and roll back on the same listener", async (t) => {
  t.mock.getter(env, "isDev", () => false);
  const admitted = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const select = await httpReleases(t, async (dir, entry) => {
    assert.equal(entry, "client-web/src/http-handlers.ts");
    const generation = path.basename(dir);
    if (generation === "broken") return { createHttpHandlers: () => null };
    return {
      createHttpHandlers(...args: Parameters<typeof createHttpHandlers>) {
        const router = express.Router();
        router.use((req, res, next) => {
          const serve = () => {
            res.set("Content-Security-Policy", `report-uri /${generation}/reports`);
            next();
          };
          if (req.query.hold !== "1") return serve();
          admitted.resolve();
          resume.promise.then(serve).catch(next);
        });
        return router.use(createHttpHandlers(...args));
      },
    };
  });
  const server = http.createServer(createClientApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const initial = await fetch(root);
  assert.equal(initial.status, 200);
  const original = await initial.text();
  assert.match(original, /<head>/);
  const policy = "content-security-policy";
  await select("A");
  const pending = fetch(root + "?hold=1");
  try {
    await Promise.race([admitted.promise, pending.then(() => assert.fail("A did not admit the request"))]);
    for (const id of ["B", "broken"]) {
      await select(id);
      const current = await fetch(root);
      assert.equal(current.headers.get(policy), "report-uri /B/reports");
      assert.equal(await current.text(), original, "new adapters still serve the boot assets");
    }
    await select("base");
    const rolledBack = await fetch(root);
    assert.equal(rolledBack.headers.get(policy), null);
    assert.equal(await rolledBack.text(), original);
    resume.resolve();
    const finished = await pending;
    assert.equal(finished.headers.get(policy), "report-uri /A/reports");
    assert.equal(finished.headers.get("cache-control"), "no-store");
    assert.equal(await finished.text(), original);
  } finally {
    resume.resolve();
    await pending;
  }
});
