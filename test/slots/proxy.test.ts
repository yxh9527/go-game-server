import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test, { type TestContext } from "node:test";
import express from "express";
import { mountSlotsProxy } from "../../cache/hall/slots-proxy";
import { createApp } from "../../hall/src/create-app";

async function listen(t: TestContext, server: http.Server, host = "127.0.0.1") {
  server.listen(0, host);
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `${address.family === "IPv6" ? `[${host}]` : host}:${address.port}`;
}

async function proxy(t: TestContext, target: string, timeout?: number) {
  const app = express();
  const errors: unknown[][] = [];
  mountSlotsProxy(app, target, { error: (...args) => errors.push(args) }, timeout);
  const origin = "http://" + (await listen(t, http.createServer(app)));
  return { url: origin + "/game-api/a%2Fb/v4/Spin?q=a%26b", errors };
}

test("production hall never relays either slots API even with a legacy config", async (t) => {
  const requests: string[] = [];
  const target = await listen(
    t,
    http.createServer((req, res) => {
      requests.push(req.url!);
      res.end();
    }),
  );
  const hall = await createApp({
    env: "prod",
    config: { slots_server: target, public: { hall_url: "http://hall.example" } },
    log: console,
    matchStore: { listMatches: () => [] },
    roomStore: { list: () => [] },
  });
  const base = "http://" + (await listen(t, http.createServer(hall)));
  for (const path of [
    "/game-api/double-fortune/v4/Spin",
    "/web-api/game-proxy/v2/BetSummary/Get",
  ]) {
    const response = await fetch(base + path, { method: "POST" });
    assert.equal(response.status, 404);
  }
  assert.deepEqual(requests, []);
  const page = await fetch(base + "/48/index.html");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Double Fortune<\/title>/);
});

test("slots unavailable: return 502 and log the failure without query or cookie", async (t) => {
  const server = http.createServer();
  const target = await listen(t, server);
  const { url, errors } = await proxy(t, target);
  server.close();
  await once(server, "close");
  const response = await fetch(url, { method: "POST", headers: { cookie: "session=private" } });
  assert.equal(response.status, 502);
  assert.equal(errors.length, 1);
  assert.ok(errors[0].some((item) => item instanceof Error));
  assert.doesNotMatch(JSON.stringify(errors), /private|a%26b/);
});

test(
  "slots timeout closes the upstream and never retries the spin",
  { timeout: 3000 },
  async (t) => {
    let spins = 0;
    const closed = Promise.withResolvers<void>();
    const target = await listen(
      t,
      http.createServer((_req, res) => {
        spins++;
        res.once("close", closed.resolve);
      }),
    );
    const { url, errors } = await proxy(t, target, 200);
    assert.equal((await fetch(url, { method: "POST" })).status, 502);
    await closed.promise;
    assert.equal(spins, 1);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0].at(-1)), /timeout/);
  },
);

test(
  "closing the browser releases a pending slots request without an upstream failure",
  { timeout: 3000 },
  async (t) => {
    const pending = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const target = await listen(
      t,
      http.createServer((_req, res) => {
        res.once("close", closed.resolve);
        pending.resolve();
      }),
    );
    const { url, errors } = await proxy(t, target);
    const controller = new AbortController();
    const request = fetch(url, { method: "POST", signal: controller.signal });
    await pending.promise;
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
    await closed.promise;
    assert.deepEqual(errors, []);
  },
);

test("slots IPv6 upstream preserves the encoded request and the response status", async (t) => {
  const server = http.createServer((req, res) => res.writeHead(202).end(req.url));
  let target: string;
  try {
    target = await listen(t, server, "::1");
  } catch (error) {
    if (["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes((error as NodeJS.ErrnoException).code ?? ""))
      return t.skip("IPv6 loopback unavailable");
    throw error;
  }
  const { url, errors } = await proxy(t, target);
  const result = await fetch(url, { method: "POST" });
  assert.equal(result.status, 202);
  assert.equal(await result.text(), "/game-api/a%2Fb/v4/Spin?q=a%26b");
  assert.deepEqual(errors, []);
});
