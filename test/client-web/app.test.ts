import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import vm from "node:vm";
import test from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clientVersion, createClientApp } from "../../hall/src/client/app";
import { createApp } from "../../hall/src/create-app";
import { langModuleFiles } from "../../hall/src/client/http-handlers";
import { CLIENT_DEV_PATCH } from "../../cache/client-web/dev-patch";
import { adaptHoldemReplayResponse } from "../../hall/src/client/holdem-replay-response";
import { adaptPlayerPanelResponse } from "../../hall/src/client/player-panel-response";
import { adaptRoomUiResponse } from "../../hall/src/client/room-ui-response";
import { adaptHundredCleanupResponse } from "../../hall/src/client/hundred-cleanup-response";

import { once } from "node:events";
import type { AddressInfo } from "node:net";

test("hall logs asset errors once and preserves the range status and headers", async (t) => {
  const errors: { status?: number }[] = [];
  const app = await createApp({
    env: "dev",
    config: { public: { hall_url: "http://hall.example" } },
    log: { error: (err) => errors.push(err as { status?: number }) },
    matchStore: { listMatches: () => [] },
    roomStore: { list: () => [] },
  });
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const stopped = once(server, "close");
    server.close();
    await stopped;
  });
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const response = await fetch(origin + "/assets/Holdem/native/19/191afff0f.png", {
    headers: { Range: "bytes=999999999-" },
  });
  assert.equal(response.status, 416);
  assert.match(response.headers.get("content-range") ?? "", /^bytes \*\/\d+$/);
  assert.equal(await response.text(), "Range Not Satisfiable");
  assert.deepEqual(
    errors.map((error) => error.status),
    [416],
  );
});

test("main script serves the spectator replay fix at both routes without rewriting original static assets", async () => {
  const file = new URL("../../static/client/2.0.1279/assets/main/index.88f4e.js", import.meta.url);
  const earlyFile = new URL("../../static/client/2.0.1279/js/webHallEarly.js", import.meta.url);
  const original = fs.readFileSync(file, "utf8"),
    originalEarly = fs.readFileSync(earlyFile, "utf8"),
    expected = adaptHundredCleanupResponse(
      adaptRoomUiResponse(adaptPlayerPanelResponse(adaptHoldemReplayResponse(original))),
    );
  assert.notEqual(expected, original);
  assert.equal(adaptHoldemReplayResponse(expected), expected);
  assert.equal(adaptHoldemReplayResponse("unrelated bundle"), "unrelated bundle");
  const server = http.createServer(createClientApp());
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    for (const route of ["/2.0.1279/assets/main/index.88f4e.js", "/assets/main/index.88f4e.js"]) {
      const response = await fetch(
        "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port + route,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assert.ok(response.headers.get("etag"));
      assert.equal(await response.text(), expected);
      const unchanged = await new Promise<number>((resolve, reject) => {
        http
          .get(
            "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port + route,
            { headers: { "If-None-Match": response.headers.get("etag")! } },
            (conditional) => {
              conditional.resume();
              conditional.on("end", () => resolve(conditional.statusCode!));
            },
          )
          .on("error", reject);
      });
      assert.equal(unchanged, 304);
    }
    const earlyResponse = await fetch(
      "http://127.0.0.1:" +
        (server.address() as import("node:net").AddressInfo).port +
        "/2.0.1279/js/webHallEarly.js",
    );
    const earlyBody = await earlyResponse.text();
    assert.equal(earlyResponse.status, 200);
    assert.equal(earlyResponse.headers.get("cache-control"), "no-store");
    assert.ok(earlyBody.startsWith(originalEarly));
    assert.match(earlyBody, /type: "webHallReady"/);
    assert.match(earlyBody, /type: "webHallClientReady"/);
    const readyMessages: { type: string; target: string }[] = [];
    const earlyListeners: ((event: { data: unknown }) => void)[] = [];
    const earlyWindow = {
      location: { search: "?isWebHall=1" },
      __webHallEarly: undefined as
        { take: () => { openGame: unknown; changeType: unknown } | null } | undefined,
      parent: {
        postMessage: (message: { type: string }, target: string) =>
          readyMessages.push({ type: message.type, target }),
      },
      addEventListener: (_type: string, listener: (event: { data: unknown }) => void) =>
        earlyListeners.push(listener),
      removeEventListener() {},
    };
    vm.runInNewContext(earlyBody, {
      window: earlyWindow,
      URLSearchParams,
      console: { log() {}, error() {} },
    });
    assert.deepEqual(readyMessages, [{ type: "webHallReady", target: "*" }]);
    earlyListeners[0]!({ data: { type: "openGame", value: { joinRoom: { roomId: 123 } } } });
    const cached = earlyWindow.__webHallEarly?.take();
    assert.equal(
      (cached?.openGame as { value: { joinRoom: { roomId: number } } }).value.joinRoom.roomId,
      123,
    );
    assert.deepEqual(readyMessages, [
      { type: "webHallReady", target: "*" },
      { type: "webHallClientReady", target: "*" },
    ]);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.equal(fs.readFileSync(earlyFile, "utf8"), originalEarly);
  } finally {
    await new Promise<any>((resolve: (value?: any) => void) => server.close(resolve));
  }
});

test("Zjh script serves a clean inning diagnostic without rewriting original static assets", async () => {
  const file = new URL("../../static/client/2.0.1279/assets/Zjh/index.df153.js", import.meta.url);
  const original = fs.readFileSync(file, "utf8"),
    server = http.createServer(createClientApp());
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    const response = await fetch(
      "http://127.0.0.1:" +
        (server.address() as import("node:net").AddressInfo).port +
        "/2.0.1279/assets/Zjh/index.df153.js",
    );
    const source = await response.text();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    assert.equal(response.headers.get("content-encoding"), "gzip");
    assert.ok(response.headers.get("etag"));
    assert.ok(source.includes("console['log']('----------',az)"));
    assert.ok(source.includes("this['replayRoomId']"), "serves the selected-hand ID fix");
    assert.ok(source.includes("['roomState']!==2"), "wait UI remains visible until actual play");
    assert.ok(source.includes("startGameBtNd"), "game-state pushes can hide the wait UI");
    assert.ok(!source.includes("console['error']('----------',az)"));
    assert.equal(fs.readFileSync(file, "utf8"), original);
  } finally {
    await new Promise<any>((resolve: (value?: any) => void, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("Dzjh serves the seat-start correction at its browser asset route", async () => {
  const file = new URL("../../static/client/2.0.1279/assets/Dzjh/index.e6367.js", import.meta.url);
  const original = fs.readFileSync(file, "utf8");
  const server = http.createServer(createClientApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const response = await fetch(
      "http://127.0.0.1:" +
        (server.address() as import("node:net").AddressInfo).port +
        "/assets/Dzjh/index.e6367.js",
    );
    const source = await response.text();
    assert.equal(response.status, 200);
    assert.match(source, /\['roomState'\]!==2/);
    assert.match(source, /startGameBtNd/);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("Bairen host initialization keeps diagnostics without reporting every ordinary entry as an error", async () => {
  const file = new URL(
    "../../static/client/2.0.1279/assets/Bairen/index.85029.js",
    import.meta.url,
  );
  const original = fs.readFileSync(file, "utf8"),
    expected = adaptHundredCleanupResponse(adaptRoomUiResponse(original)),
    server = http.createServer(createClientApp());
  assert.notEqual(expected, original);
  new vm.Script(expected);
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    for (const route of [
      "/2.0.1279/assets/Bairen/index.85029.js",
      "/assets/Bairen/index.85029.js",
    ]) {
      const response = await fetch(
        "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port + route,
      );
      assert.equal(response.status, 200);
      assert.equal(await response.text(), expected);
    }
    assert.equal(fs.readFileSync(file, "utf8"), original);
  } finally {
    await new Promise<any>((resolve: (value?: any) => void, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("client version reads static/client", () => {
  assert.equal(clientVersion(), "2.0.1279");
});

test("langModuleFiles finds hashed common bundle files", () => {
  const clientDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../static/client/2.0.1279",
  );
  const files = langModuleFiles(clientDir, "common");
  assert.ok(files);
  assert.equal(files.config, "config.cc744.json");
  assert.equal(files.index, "index.cc744.js");
});

test("client app serves local avatar files by avatar ID", async () => {
  const server = http.createServer(createClientApp());
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/avator/90007.png`,
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^image\/png/);
  } finally {
    await new Promise<any>((resolve: (value?: any) => void, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("the Holdem preload alias serves the original shared card texture", async (t) => {
  const original = fs.readFileSync(
    new URL(
      "../../static/client/2.0.1279/assets/Dzjh/native/19/191afff0f.37075.png",
      import.meta.url,
    ),
  );
  const server = http.createServer(createClientApp());
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as import("node:net").AddressInfo;
  for (const prefix of ["/2.0.1279", ""]) {
    const response = await fetch(
      `http://127.0.0.1:${port}${prefix}/assets/Holdem/native/19/191afff0f.png`,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
  }
});

test("local electronic entry and shared assets serve the captured game shell", async (t) => {
  const server = http.createServer(createClientApp());
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const shell = await fetch(`${origin}/135/index.html?gid=135`);
  assert.equal(shell.status, 200);
  const params = new URL(shell.url).searchParams;
  assert.equal(params.get("or"), `//127.0.0.1:${port}`);
  assert.equal(params.get("btt"), "2");
  assert.equal(params.get("gid"), "135");
  const html = await shell.text();
  assert.match(html, /<title>Wild Bounty Showdown<\/title>/);
  assert.match(html, /id="main-script"/);
  assert.doesNotMatch(html, /staticskg1\.buzhaoji\.top|sk\.buzhaoji\.top/);
  assert.match(html, /\/common\/go_brand_loader\.js/);
  assert.doesNotMatch(html, /msg-recorder\.js/);
  assert.equal((await fetch(`${origin}/elec/135/index.html`)).status, 404);
  const icon = await fetch(`${origin}/favicon/favicon.ico`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/png");
  await icon.body?.cancel();
  const loader = await fetch(`${origin}/common/zsg-load-scripts-740-1.js?v=14`);
  assert.equal(loader.status, 200);
  assert.match(await loader.text(), /HEAD_STYLES/);
  for (const asset of ["shared/go_dipai_logo.png", "loader/04.js", "48/4bb4a4526f.0f160.png"]) {
    const file = fs.readFileSync(new URL(`../../static/client/slots/${asset}`, import.meta.url));
    for (const prefix of ["", "/slots"]) {
      const response = await fetch(`${origin}${prefix}/${asset}`);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), file);
    }
  }
});
test("client app serves the unmodified Next.js and lobby assets", async (t) => {
  const server = http.createServer(createClientApp());
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const chunks = new URL("../../static/hall/_next/static/chunks/", import.meta.url);
  const webpack = fs.readdirSync(chunks).find((name) => /^webpack-.*\.js$/.test(name));
  assert.ok(webpack);
  const chunk = await fetch(`${origin}/_next/static/chunks/${webpack}`);
  assert.equal(chunk.status, 200);
  assert.match(chunk.headers.get("content-type") || "", /javascript/);
  const css = await fetch(`${origin}/_next/static/css/4452923a3e9de074.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type") || "", /text\/css/);
  const lobbyIcon = await fetch(`${origin}/l01/img/refresh.svg`);
  assert.equal(lobbyIcon.status, 200);
  assert.match(await lobbyIcon.text(), /<svg/i);
});

test("client app caches fingerprinted Cocos assets but keeps bootstrap files revalidatable", async (t) => {
  const server = http.createServer(createClientApp());
  t.after(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const engine = await fetch(`${origin}/2.0.1279/cocos2d-js-min.ff9f6.js`);
  assert.equal(engine.status, 200);
  assert.equal(engine.headers.get("cache-control"), "public, max-age=31536000, immutable");

  const bundleConfig = await fetch(`${origin}/2.0.1279/assets/Holdem/config.55219.json`);
  assert.equal(bundleConfig.status, 200);
  assert.equal(bundleConfig.headers.get("cache-control"), "public, max-age=31536000, immutable");

  const pathMap = await fetch(`${origin}/2.0.1279/paths.js`);
  assert.equal(pathMap.status, 200);
  assert.equal(pathMap.headers.get("cache-control"), "public, max-age=0");
});

test("local overrides serve scripts, assets and cache validations with CORS", async () => {
  const server = http.createServer(createClientApp());
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  try {
    const url = base + "/2.0.1279/assets/main/index.88f4e.js";
    const script = await fetch(url, { headers: { Origin: "https://www.boyuee.top" } });
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type"), /javascript/);
    assert.equal(script.headers.get("access-control-allow-origin"), "*");
    await script.arrayBuffer();
    const cached = await new Promise<any>((resolve: (value?: any) => void, reject) => {
      http
        .get(
          url,
          { headers: { Origin: "null", "If-None-Match": script.headers.get("etag") } },
          (response) => {
            response.resume();
            response.on("end", () => resolve(response));
          },
        )
        .on("error", reject);
    });
    assert.equal(cached.statusCode, 304);
    assert.equal(cached.headers["access-control-allow-origin"], "*");
    const options = await fetch(url, {
      method: "OPTIONS",
      headers: {
        Origin: "https://www.boyuee.top",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "x-requested-with",
      },
    });
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("access-control-allow-origin"), "*");
    assert.match(options.headers.get("access-control-allow-headers"), /x-requested-with/);
    const image = await fetch(base + "/avator/90007.png", {
      headers: { Origin: "https://www.boyuee.top" },
    });
    assert.equal(image.headers.get("access-control-allow-origin"), "*");
    await image.arrayBuffer();
  } finally {
    server.closeAllConnections();
    await new Promise<any>((resolve: (value?: any) => void, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("client app injects runtime fixes into the served game page", async () => {
  const server = http.createServer(createClientApp());
  await new Promise<any>((resolve: (value?: any) => void) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  try {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/2.0.1279/`,
    );
    assert.equal(response.status, 200);
    assert.match(await response.text(), /skip hundred cleanup without hundredDomain/);
  } finally {
    await new Promise<any>((resolve: (value?: any) => void, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("client dev patch remaps language bundles and keeps console", () => {
  assert.match(CLIENT_DEV_PATCH, /holdemGame_/);
  assert.match(CLIENT_DEV_PATCH, /keepConsole/);
  assert.match(CLIENT_DEV_PATCH, /force webHallOb/);
  assert.match(CLIENT_DEV_PATCH, /installBundle/);
  assert.match(CLIENT_DEV_PATCH, /mappedBundle/);
  assert.match(CLIENT_DEV_PATCH, /flushOpenGame|deliver handleOpenGame/);
  assert.match(CLIENT_DEV_PATCH, /rewriteAssetUrl/);
  assert.match(CLIENT_DEV_PATCH, /peekOpenGame/);
  assert.match(CLIENT_DEV_PATCH, /findHandleOpenGame|getClassByName/);
  assert.match(CLIENT_DEV_PATCH, /capture openGame/);
  assert.match(CLIENT_DEV_PATCH, /scene\.name === "webHallOb"/);
  assert.match(CLIENT_DEV_PATCH, /WebHallOb\.start|afterStart/);
  assert.match(CLIENT_DEV_PATCH, /post gameLoaded/);
  assert.match(CLIENT_DEV_PATCH, /loadScene/);
  assert.match(CLIENT_DEV_PATCH, /loadSceneDirect/);
  assert.match(CLIENT_DEV_PATCH, /runSceneImmediate/);
  assert.match(CLIENT_DEV_PATCH, /api\\.pansu\\.xyz/);
  assert.match(CLIENT_DEV_PATCH, /lobby\.localhost/);
  assert.match(CLIENT_DEV_PATCH, /hide persist|hideBairenOverlay/);
  assert.match(CLIENT_DEV_PATCH, /addPersistRootNode/);
  assert.match(CLIENT_DEV_PATCH, /_persistRootNodes/);
  assert.match(CLIENT_DEV_PATCH, /loadedSends/);
  assert.match(CLIENT_DEV_PATCH, /persist hook/);
  assert.match(CLIENT_DEV_PATCH, /hide launch overlay/);
  assert.match(CLIENT_DEV_PATCH, /launchOverlayHidden/);
  assert.match(CLIENT_DEV_PATCH, /launch-new-api/);
  assert.match(CLIENT_DEV_PATCH, /function isLoadingPersist/);
  assert.match(CLIENT_DEV_PATCH, /skip hundred cleanup without hundredDomain/);
  assert.match(CLIENT_DEV_PATCH, /connectTips/);
  assert.match(CLIENT_DEV_PATCH, /hideConnectTips|isLoadingPersist/);
  assert.match(CLIENT_DEV_PATCH, /joinRoom\.isOb = true/);
  assert.match(CLIENT_DEV_PATCH, /hookSceneRequests/);
  assert.doesNotMatch(CLIENT_DEV_PATCH, /scheduleGameScene/);
  assert.match(CLIENT_DEV_PATCH, /scene already active/);
  assert.match(CLIENT_DEV_PATCH, /skip duplicate scene/);
  assert.match(CLIENT_DEV_PATCH, /sceneReady/);
  assert.match(CLIENT_DEV_PATCH, /GameCanvas/);
  assert.match(CLIENT_DEV_PATCH, /pointerEvents/);
  assert.doesNotMatch(CLIENT_DEV_PATCH, /canvas\.style\.position/);
  assert.doesNotMatch(CLIENT_DEV_PATCH, /freezeMutedNode|__gogameFrozen|pauseSystemEvents/);
  assert.match(CLIENT_DEV_PATCH, /showLoading hook|block showLoading|GameUtils showLoading hook/);
  assert.match(CLIENT_DEV_PATCH, /__gogameLaunchObs/);
});

test("hundred-game cleanup does not block ordinary room exit without a hundred domain", async () => {
  const intervalCallbacks = [];
  let cleanupCalls = 0;
  class BairenMultyBetViewModel {
    sendUnregRoomsReq(message?: any) {
      cleanupCalls += 1;
      return Promise.reject(
        new Error(message || "当前没有hundredDomain百人服地址, 无法连接百人服"),
      );
    }
  }
  const classes = { BairenMultyBetViewModel };
  const cc = {
    // Some packaged Cocos builds only retain this internal registry.
    js: { _nameToClass: classes },
    assetManager: { bundles: { forEach() {} } },
    director: { getScene: () => ({ name: "webHallOb" }) },
  };
  const window = {
    cc,
    location: {
      href: "http://www.localhost:11042/2.0.1279/?userId=10001&openId=10001&isWebHall=1",
    },
    parent: { postMessage() {} },
    WebSocket: class WebSocket {},
    addEventListener() {},
  };
  const context = {
    window,
    cc,
    location: window.location,
    document: { documentElement: {}, getElementById: () => null },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    XMLHttpRequest: class XMLHttpRequest {
      open() {}
    },
    console: { log() {}, warn() {}, error() {} },
    setInterval: (fn) => {
      intervalCallbacks.push(fn);
      return intervalCallbacks.length;
    },
    clearInterval() {},
    setTimeout: () => 1,
  };
  const patch = CLIENT_DEV_PATCH.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");

  vm.runInNewContext(patch, context);
  for (const callback of intervalCallbacks) callback();
  await BairenMultyBetViewModel.prototype.sendUnregRoomsReq();
  assert.equal(await BairenMultyBetViewModel.prototype.sendUnregRoomsReq("当前无可用房间服"), 0);
  await assert.rejects(
    BairenMultyBetViewModel.prototype.sendUnregRoomsReq("unexpected failure"),
    /unexpected failure/,
  );

  assert.equal(cleanupCalls, 3);
});

test("observer snapshot enables the client's gated empty-seat request", () => {
  const intervalCallbacks = [];
  const sent = [];
  const room = {
    params: {},
    getIsOb() {
      return false;
    },
    getMyObMemberInfo() {
      return { uid: 77, userInfo: { uid: 77 } };
    },
  };
  const seatLayer = {
    _components: [
      {
        clickSeatDown() {
          if (room.getIsOb()) sent.push({ msgid: 5003, position: 6 });
        },
      },
    ],
    children: [],
  };
  const cc = {
    app: { gameRoom: room },
    js: { getClassByName: () => null, _nameToClass: {} },
    assetManager: { bundles: { forEach() {} } },
    director: { getScene: () => ({ name: "gameHoldem", children: [seatLayer] }) },
  };
  const window = {
    cc,
    location: { href: "http://www.localhost:11042/2.0.1279/?userId=77&openId=77&isWebHall=1" },
    parent: { postMessage() {} },
    WebSocket: class WebSocket {},
    addEventListener() {},
  };
  const context = {
    window,
    cc,
    location: window.location,
    document: { documentElement: {}, getElementById: () => null },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    XMLHttpRequest: class XMLHttpRequest {
      open() {}
    },
    console: { log() {}, warn() {}, error() {} },
    setInterval: (fn) => {
      intervalCallbacks.push(fn);
      return intervalCallbacks.length;
    },
    clearInterval() {},
    setTimeout: () => 1,
  };
  const patch = CLIENT_DEV_PATCH.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");

  vm.runInNewContext(patch, context);
  for (const callback of intervalCallbacks) callback();
  seatLayer._components[0].clickSeatDown();

  assert.deepEqual(sent, [{ msgid: 5003, position: 6 }]);
});

test("Holdem patch leaves game nodes and their input events untouched", () => {
  const intervalCallbacks = [];
  const bairenMultyBet: { name: string; active: boolean; [key: string]: any } = {
    name: "BairenMultyBet",
    active: true,
    pauseSystemEvents() {
      this.paused = true;
    },
  };
  const buttonLayer: { name: string; active: boolean; [key: string]: any } = {
    name: "bairen_root",
    active: true,
    pauseSystemEvents() {
      this.paused = true;
    },
  };
  const loading: { name: string; active: boolean; [key: string]: any } = {
    name: "ProgressLoading",
    active: true,
    pauseSystemEvents() {
      this.paused = true;
    },
  };
  const activeScene = { name: "gameHoldem", _children: [] };
  const roots = { a: bairenMultyBet, b: buttonLayer, c: loading };
  const cc = {
    app: {},
    game: { _persistRootNodes: roots, addPersistRootNode() {} },
    js: { getClassByName: () => null, _nameToClass: {} },
    assetManager: { bundles: { forEach() {} } },
    director: { getScene: () => activeScene },
  };
  const window = {
    cc,
    location: {
      href: "http://www.localhost:11042/2.0.1279/?userId=10001&openId=10001&isWebHall=1",
    },
    parent: { postMessage() {} },
    WebSocket: class WebSocket {},
    addEventListener() {},
  };
  const context = {
    window,
    cc,
    location: window.location,
    document: { documentElement: {}, getElementById: () => null },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    XMLHttpRequest: class XMLHttpRequest {
      open() {}
    },
    console: { log() {}, warn() {}, error() {} },
    setInterval: (fn) => {
      intervalCallbacks.push(fn);
      return intervalCallbacks.length;
    },
    clearInterval() {},
    setTimeout: () => 1,
  };
  const patch = CLIENT_DEV_PATCH.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");

  vm.runInNewContext(patch, context);
  for (const callback of intervalCallbacks) callback();

  assert.equal(bairenMultyBet.active, true);
  assert.equal(buttonLayer.active, true);
  assert.equal(bairenMultyBet.paused, undefined);
  assert.equal(buttonLayer.paused, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(bairenMultyBet, "active").get, undefined);
  assert.equal(loading.active, false);
  assert.equal(loading.paused, undefined);
  assert.equal(typeof (cc.app as any).webImgPool, "object");
});

test("webHallEarly exposes peek without consuming cache", () => {
  const src = fs.readFileSync(
    new URL("../../static/client/2.0.1279/js/webHallEarly.js", import.meta.url),
    "utf8",
  );
  assert.match(src, /function peek\(/);
  assert.match(src, /take: take, peek: peek/);
});

test("direct scene fallback skips a scene that the client entered while loading", () => {
  let activeScene = { name: "webHallOb" };
  let loadSceneCalls = 0;
  let runSceneImmediateCalls = 0;
  const loadedMessages = [];
  const retries = [];
  const gameScene = { name: "gameHoldem" };
  const bundle = {
    loadScene(_name, _progress, complete) {
      loadSceneCalls += 1;
      activeScene = gameScene;
      complete(null, gameScene);
    },
  };
  const cc = {
    Notify: class Notify {
      emitModule(..._extra: unknown[]) {}
    },
    js: { getClassByName: () => null, _nameToClass: {} },
    assetManager: { getBundle: () => bundle, bundles: { forEach() {} } },
    director: {
      getScene: () => activeScene,
      runSceneImmediate() {
        runSceneImmediateCalls += 1;
      },
    },
  };
  const window = {
    cc,
    __webHallEarly: {
      peek: () => ({ openGame: { value: { joinRoom: { roomId: 700000, roomType: 19 } } } }),
    },
    location: {
      href: "http://www.localhost:11042/2.0.1279/?userId=10001&openId=10001&isWebHall=1",
    },
    parent: {
      postMessage(message) {
        loadedMessages.push(message);
      },
    },
    WebSocket: class WebSocket {},
    addEventListener() {},
  };
  const context = {
    window,
    cc,
    location: window.location,
    document: { getElementById: () => null },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    XMLHttpRequest: class XMLHttpRequest {
      open() {}
    },
    console: { log() {}, warn() {}, error() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (callback) => {
      retries.push(callback);
      return retries.length;
    },
  };
  const patch = CLIENT_DEV_PATCH.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");

  vm.runInNewContext(patch, context);
  new cc.Notify().emitModule("common", "loading", "over", {
    module: "Holdem",
    scene: "gameHoldem",
  });
  retries.shift()();

  assert.equal(loadSceneCalls, 1);
  assert.equal(activeScene.name, "gameHoldem");
  assert.equal(runSceneImmediateCalls, 0);
  assert.equal(loadedMessages.filter((message) => message.type === "gameLoaded").length, 1);
  activeScene = { name: "webHallOb" };
  for (const retry of retries) retry();
  assert.equal(
    loadedMessages.filter((message) => message.type === "gameLoaded").length,
    1,
    "delayed gameLoaded retries cannot reveal an empty scene after gameBack",
  );
});

test("runtime SceneManager module is preferred over the direct scene fallback", async () => {
  let activeScene = { name: "webHallOb" };
  let loadSceneCalls = 0;
  let runSceneCalls = 0;
  const loadedMessages = [];
  const gameScene = { name: "gameHoldem" };
  const sceneManager = {
    currentOptions: { module: "", scene: "" },
    loadScene(options) {
      loadSceneCalls += 1;
      assert.equal(options.module, "Holdem");
      assert.equal(options.scene, "gameHoldem");
      return Promise.resolve({ sceneAsset: gameScene, options });
    },
    runScene(pack) {
      runSceneCalls += 1;
      activeScene = pack.sceneAsset;
      this.currentOptions = pack.options;
      return Promise.resolve();
    },
  };
  const cc = {
    Notify: class Notify {
      emitModule(..._extra: unknown[]) {}
    },
    js: { getClassByName: () => null, _nameToClass: {} },
    assetManager: { getBundle: () => null, bundles: { forEach() {} } },
    director: { getScene: () => activeScene },
  };
  const window = {
    cc,
    __webHallEarly: {
      peek: () => ({ openGame: { value: { joinRoom: { roomId: 700000, roomType: 19 } } } }),
    },
    __require(name) {
      assert.equal(name, "SceneManager");
      return { default: { instance: sceneManager } };
    },
    location: {
      href: "http://www.localhost:11042/2.0.1279/?userId=10001&openId=10001&isWebHall=1",
    },
    parent: {
      postMessage(message) {
        loadedMessages.push(message);
      },
    },
    WebSocket: class WebSocket {},
    addEventListener() {},
  };
  const context = {
    window,
    cc,
    location: window.location,
    document: { getElementById: () => null },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    XMLHttpRequest: class XMLHttpRequest {
      open() {}
    },
    console: { log() {}, warn() {}, error() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (fn) => {
      fn();
      return 1;
    },
  };
  const patch = CLIENT_DEV_PATCH.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, "");

  vm.runInNewContext(patch, context);
  new cc.Notify().emitModule("common", "loading", "over", {
    module: "Holdem",
    scene: "gameHoldem",
  });
  await new Promise<any>((resolve: (value?: any) => void) => setTimeout(resolve, 0));

  assert.equal(loadSceneCalls, 1);
  assert.equal(runSceneCalls, 1);
  assert.equal(activeScene.name, "gameHoldem");
  assert.ok(loadedMessages.filter((message) => message.type === "gameLoaded").length >= 1);
});
