import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Application } from "express";
import {
  mountWeb,
  publicWsHost,
  publicHundredWsHost,
  publicGameServerForRoom,
  gameServerNodeForMatch,
  withLoginQuery,
  adaptClientOrigin,
} from "../../hall/src/web.ts";
import { adaptRoomListRefresh } from "../../hall/src/room-list-refresh.ts";
import type {
  HallWebRequest,
  HallWebRuntime,
  HallWebDevelopmentPatch,
} from "../../hall/src/web-types.ts";
import * as developmentPatch from "../../cache/hall/dev-patch.ts";
import type { ServiceConfig } from "../../shared/types.ts";
import { hallWebFixture } from "../fixtures/hot-hall-web.mts";

async function listen(t: TestContext, currentApp: () => Application) {
  const server = http.createServer((req, res) => currentApp()(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return (url: string, host = "lobby.example") =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        http
          .get(
            {
              host: "127.0.0.1",
              port: (server.address() as AddressInfo).port,
              path: url,
              headers: { host },
            },
            (res) => {
              let body = "";
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => (body += chunk));
              res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
            },
          )
          .on("error", reject);
      },
    );
}

test("hall web contracts retain concrete address results, minimal host inputs and unknown parsed query values", () => {
  const patch: HallWebDevelopmentPatch = developmentPatch;
  assert.equal(typeof patch.HALL_DEV_PATCH, "string");
  const config: ServiceConfig = {
    game_server: "internal:11041",
    public: {
      game_ws_url: "wss://game.example:8443/socket",
      hundred_ws_url: "wss://game.example:8443/hundred",
    },
  };
  const address: string = publicWsHost({ headers: { host: 42 } }, config, "prod");
  assert.equal(address, "game.example:8443/socket");
  assert.equal(publicHundredWsHost(null, config, "dev"), "game.example:8443/hundred");
  assert.equal(config.game_server, "internal:11041");
  const owner = gameServerNodeForMatch(config, "7", "9");
  assert.equal(
    publicGameServerForRoom(config, { roomType: 19, roomId: 700000 }),
    "game.example:8443/socket",
  );
  assert.equal(gameServerNodeForMatch(config, 7, 9, owner.id).id, owner.id);
  assert.throws(() => gameServerNodeForMatch(config, 7, 9, "missing-owner"), { status: 503 });
  const verify = (request: HallWebRequest) => {
    // @ts-expect-error Parsed query values have not been validated as strings.
    const token: string = request.query.token;
    // @ts-expect-error HTML mounting requires the original service configuration.
    const runtime: HallWebRuntime = {};
    // @ts-expect-error Resource adaptation requires source text.
    adaptClientOrigin({}, "http://client.example");
    void token;
    void runtime;
  };
  void verify;
});

test("actual typed hall routes preserve duplicate-query coercion, issued tokens and fallback routes without redirect loops", async (t) => {
  const app = express();
  mountWeb(app, { config: { public: { hall_url: "http://one.example:11042" } } });
  const get = await listen(t, () => app);
  const query = "userId=42&token=issued%2Bvalue&userToken=old&note=a&note=b";
  const redirected = await get("/game?" + query);
  assert.equal(redirected.status, 302);
  const target = new URL(redirected.headers.location!, "http://one.example:11042");
  assert.equal(target.pathname, "/21/0");
  assert.equal(target.searchParams.get("note"), "a,b");
  assert.equal(target.searchParams.get("userToken"), "issued+value");
  assert.equal(target.searchParams.get("openId"), "42");
  const served = await get(target.pathname + target.search);
  assert.equal(served.status, 200);
  assert.equal(served.headers["cache-control"], "no-store");
  const versioned = await get("/2.0.1279/21/0?" + query);
  assert.equal(versioned.status, 302);
  const versionTarget = new URL(versioned.headers.location!, "http://one.example");
  assert.equal(versionTarget.searchParams.get("v"), "2.0.1279");
  assert.equal((await get(versionTarget.pathname + versionTarget.search)).status, 200);
  assert.equal((await get("/not-a-version/game")).status, 404);
  assert.equal((await get("/assets/not-a-hall")).status, 404);
  const data = await get("/_next/data/build/game.json");
  assert.equal(data.status, 200);
  assert.deepEqual(JSON.parse(data.body), { pageProps: {}, __N_SSG: true });
});

test("actual web replacements keep pending routes and each iframe origin while refreshing changed asset copies", async (t) => {
  const hot = hallWebFixture();
  t.after(() => hot.close());
  const entry = hot.sources.find((item) => item.file.endsWith("web.ts")) as {
    file: string;
    source: string;
    copy: string;
  };
  const assets = path.join(path.dirname(entry.copy), "static"),
    pages = path.join(assets, "hall/_next/static/chunks/pages"),
    chunks = path.dirname(pages);
  fs.mkdirSync(pages, { recursive: true });
  fs.mkdirSync(path.join(assets, "hall/21/0"), { recursive: true });
  fs.writeFileSync(
    path.join(assets, "hall/21/0/index.html"),
    "<!doctype html><head></head><body>isolated hall</body>",
  );
  const originalChunks = new URL("../../static/hall/_next/static/chunks/", import.meta.url),
    originalPages = new URL("pages/", originalChunks);
  const pageName = fs.readdirSync(originalPages).find((name) => /^_app[-.].*\.js$/.test(name))!,
    chunkName = fs.readdirSync(originalChunks).find((name) => /^434[.-][a-f0-9]+\.js$/.test(name))!;
  const pageSource = fs.readFileSync(new URL(pageName, originalPages), "utf8"),
    chunkSource = fs.readFileSync(new URL(chunkName, originalChunks), "utf8");
  fs.writeFileSync(path.join(pages, pageName), pageSource);
  fs.writeFileSync(path.join(chunks, chunkName), chunkSource);
  entry.source = entry.source.replace(
    /^const staticRoot = .*;$/m,
    "const staticRoot = " + JSON.stringify(assets) + ";",
  );
  const config = (origin: string): HallWebRuntime => ({
    config: { public: { hall_url: "http://hall.example", client_url: origin } },
  });
  hot.write(0);
  const old: typeof import("../../hall/src/web.ts") = await hot.load("web.ts", 0),
    first = express();
  let app = first,
    release!: () => void,
    started!: () => void,
    released = false;
  const pendingStarted = new Promise<void>((resolve) => (started = resolve));
  const resume = () => {
    if (!released) {
      released = true;
      release();
    }
  };
  first.use((req, _res, next) => {
    if (req.query.hold === "yes") {
      release = next;
      started();
    } else next();
  });
  old.mountWeb(first, config("http://old.example:4000"));
  const get = await listen(t, () => app),
    url = "/_next/static/chunks/pages/" + pageName;
  const before = await get(url);
  assert.match(before.body, /let n=new URL\("http:\/\/old.example:4000"\)/);
  assert.equal(before.headers["cache-control"], "no-store");
  const pending = get(url + "?hold=yes");
  await pendingStarted;
  try {
    hot.write(1);
    const next: typeof import("../../hall/src/web.ts") = await hot.load("web.ts", 1),
      second = express();
    next.mountWeb(second, config("http://new.example:4001"));
    app = second;
    const current = await get(url);
    assert.match(current.body, /let n=new URL\("http:\/\/new.example:4001"\)/);
    fs.writeFileSync(path.join(pages, pageName), "/* changed asset */\n" + pageSource);
    fs.writeFileSync(path.join(chunks, chunkName), "/* changed list */\n" + chunkSource);
    const modified = new Date(Date.now() + 2000);
    fs.utimesSync(path.join(pages, pageName), modified, modified);
    fs.utimesSync(path.join(chunks, chunkName), modified, modified);
    assert.match((await get(url)).body, /changed asset/);
    const list = await get("/_next/static/chunks/" + chunkName);
    assert.match(list.body, /changed list/);
    assert.match(list.body, /silent:!0/);
    resume();
    const original = await pending;
    assert.match(original.body, /changed asset/);
    assert.match(original.body, /let n=new URL\("http:\/\/old.example:4000"\)/);
    assert.doesNotMatch(original.body, /new\.example/);
    assert.equal(original.status, 200);
    assert.equal(hot.loader.stats().pendingEntries, 0);
  } finally {
    resume();
    await pending;
  }
});

test("asset adapters preserve source text, escape embedded origins and reject changed client layouts", () => {
  const pages = new URL("../../static/hall/_next/static/chunks/pages/", import.meta.url),
    name = fs.readdirSync(pages).find((name) => /^_app[-.].*\.js$/.test(name))!;
  const original = fs.readFileSync(new URL(name, pages), "utf8"),
    origin = "http://client.example/</script>";
  const adapted: string = adaptClientOrigin(original, origin);
  assert.ok(adapted.includes(JSON.stringify(origin).replaceAll("<", "\\u003c")));
  assert.equal(fs.readFileSync(new URL(name, pages), "utf8"), original);
  assert.throws(() => adaptClientOrigin("changed client", origin), /does not match/);
  assert.throws(() => adaptRoomListRefresh("changed room list"), /layout changed/);
  const normalized = withLoginQuery("/21/0?userId=42&token=issued", "2.0.1279");
  assert.equal(withLoginQuery(normalized, "2.0.1279"), normalized);
});
