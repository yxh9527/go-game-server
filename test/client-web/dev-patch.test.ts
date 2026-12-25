import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { CLIENT_DEV_PATCH } from "../../cache/client-web/dev-patch";

// Run the injected adapter with a real message/cache lifecycle and a virtual
// clock, so a long idle hall and callbacks from earlier entries are exercised.
function browser({
  early = false,
  handler = true,
  nativeStart = false,
  nativeMessage = false,
  nativeLoading,
}: Record<string, any> = {}) {
  let now = 0;
  let nextTimer = 0;
  let activeScene: { name: string; [key: string]: any } = { name: "webHallOb" };
  let onOpen = (..._extra: unknown[]) => {};
  let onLoad = (_name, _progress, done) => done(null, { name: "gameHoldem" });
  const timers = new Map();
  const listeners = [];
  const logs = [];
  const opens = [];
  const loaded = [];
  const runs = [];
  const loads = [];
  const classes: { [key: string]: any } = {};
  class Notify {
    emitModule(..._extra: unknown[]) {
      return nativeLoading ?? "original-notification";
    }
  }
  function WebHallOb() {}
  WebHallOb.handleOpenGame = (value) => {
    if (nativeMessage) (WebHallOb as any)._entering = true;
    opens.push(value);
    onOpen(value);
  };
  WebHallOb.prototype.start = function () {
    if (!nativeStart) return;
    const cache = window.__webHallEarly.take();
    if (cache?.openGame) WebHallOb.handleOpenGame(cache.openGame.value);
  };
  if (handler) classes.WebHallOb = WebHallOb;
  if (nativeMessage)
    listeners.push({
      type: "message",
      capture: false,
      fn: (event) => {
        if (event.data.type === "openGame") WebHallOb.handleOpenGame(event.data.value);
      },
    });
  if (nativeStart) activeScene._components = [new WebHallOb()];
  const bundle = {
    loadScene(name, progress, done) {
      loads.push(name);
      onLoad(name, progress, done);
    },
  };
  const cc = {
    Notify,
    js: { getClassByName: (name) => classes[name] || null, _nameToClass: classes },
    director: {
      getScene: () => activeScene,
      runSceneImmediate(scene, _before, after) {
        runs.push(scene.name);
        activeScene = scene;
        after?.();
      },
    },
    assetManager: { getBundle: () => bundle, bundles: { forEach() {} } },
  };
  const location = {
    href: "http://www.localhost:11042/2.0.1279/?userId=10001&openId=10001&isWebHall=1",
    search: "?userId=10001&openId=10001&isWebHall=1",
  };
  const window: {
    cc: any;
    location: any;
    WebSocket: typeof WebSocket;
    parent: any;
    [key: string]: any;
  } = {
    cc,
    location,
    WebSocket: class WebSocket {},
    parent: { postMessage: (message) => loaded.push(message) },
    addEventListener(type, fn, capture = false) {
      listeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn) {
      const index = listeners.findIndex((entry) => entry.type === type && entry.fn === fn);
      if (index >= 0) listeners.splice(index, 1);
    },
  } as any;
  function timer(fn, delay, interval = 0) {
    const id = ++nextTimer;
    timers.set(id, { fn, at: now + delay, interval });
    return id;
  }
  const context = {
    window,
    cc,
    location,
    URL,
    URLSearchParams,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    document: { getElementById: () => null },
    history: { replaceState() {} },
    XMLHttpRequest: class XMLHttpRequest {
      open() {}
    },
    console: { log: (...args) => logs.push(args.join(" ")), warn() {}, error() {} },
    setInterval: (fn, delay) => timer(fn, delay, delay),
    clearInterval: (id) => timers.delete(id),
    setTimeout: (fn, delay = 0) => timer(fn, delay),
    clearTimeout: (id) => timers.delete(id),
  };
  vm.createContext(context);
  if (early)
    vm.runInContext(
      fs.readFileSync(
        new URL("../../static/client/2.0.1279/js/webHallEarly.js", import.meta.url),
        "utf8",
      ),
      context,
    );
  vm.runInContext(
    CLIENT_DEV_PATCH.replace(/^<script>\s*/, "").replace(/\s*<\/script>$/, ""),
    context,
  );
  return {
    logs,
    opens,
    loaded,
    runs,
    loads,
    window,
    nativeStart() {
      activeScene._components[0].start();
    },
    requestScene(options) {
      return new Notify().emitModule("common", "loading", "over", options);
    },
    setScene(name) {
      activeScene = { name };
      if (name === "webHallOb" && nativeStart) activeScene._components = [new WebHallOb()];
    },
    setHandler(fn) {
      onOpen = fn;
      classes.WebHallOb = WebHallOb;
    },
    setLoader(fn) {
      onLoad = fn;
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const entry = [...timers]
          .filter(([, task]: any[]) => task.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry) break;
        const [id, task] = entry;
        now = task.at;
        if (task.interval) task.at += task.interval;
        else timers.delete(id);
        task.fn();
      }
      now = until;
    },
    open(roomId, roomType = 25) {
      const data = { type: "openGame", value: { joinRoom: { roomId, roomType, isOb: false } } };
      for (const listener of [...listeners].sort((a, b) => Number(b.capture) - Number(a.capture))) {
        if (listener.type === "message") listener.fn({ data, source: window.parent });
      }
    },
  };
}

test("shared loading notification opens the requested Zjh bundle and retires callbacks on exit", () => {
  const page = browser();
  page.setLoader((name, _progress, done) => done(null, { name }));
  page.open(25010000, 25);
  assert.equal(page.requestScene({ module: "Zjh", scene: "gameZjh" }), "original-notification");
  page.advance(200);
  assert.deepEqual(page.loads, ["gameZjh"]);
  assert.deepEqual(page.runs, ["gameZjh"]);
  assert.ok(page.loaded.length > 0);
  page.requestScene({ module: "Zjh", scene: "gameZjh" });
  page.advance(200);
  assert.equal(page.runs.length, 1, "does not reset a live game scene");
  page.setScene("webHallOb");
  page.advance(200);
  const count = page.loaded.length;
  page.requestScene({ module: "Zjh", scene: "gameZjh" });
  page.advance(3000);
  assert.equal(page.runs.length, 1);
  assert.equal(page.loaded.length, count);
});

test("native loading owns the scene until its asynchronous notification settles", async () => {
  const loading = Promise.withResolvers<string>();
  const page = browser({ nativeLoading: loading.promise });
  page.open(63010026, 63);
  const notification = page.requestScene({ module: "Scratch", scene: "gglsj" });
  page.advance(1000);
  assert.deepEqual(page.loads, [], "the fallback must not race the native load");
  page.setScene("gglsj");
  loading.resolve("native completion");
  assert.equal(await notification, "native completion");
  page.setScene("webHallOb");
  page.advance(3000);
  assert.deepEqual(page.runs, [], "a completed entry must not reopen after exit");
});

test("a blocked native notification permits fallback but cannot restart the game after exit", async () => {
  const loading = Promise.withResolvers<void>();
  const page = browser({ nativeLoading: loading.promise });
  page.open(700000, 19);
  const notification = page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(3000);
  assert.deepEqual(page.runs, ["gameHoldem"]);
  page.setScene("webHallOb");
  loading.resolve();
  await notification;
  page.advance(3000);
  assert.deepEqual(page.runs, ["gameHoldem"]);
});

test("the native message consumer owns entry before the fallback and is never called twice", () => {
  const page = browser({ nativeMessage: true });
  page.open(25010000, 25);
  page.advance(3000);
  assert.equal(page.opens.length, 1, "capture fallback cannot leave a duplicate native request");
  assert.equal(page.opens[0].joinRoom.roomId, 25010000);
});

test("polling cannot invoke a waiting component start already run by Cocos a second time", () => {
  const page = browser({ early: true, nativeStart: true });
  page.setScene("launch");
  page.open(25010000, 25);
  page.advance(200);
  page.setScene("webHallOb");
  page.nativeStart();
  page.advance(3000);
  assert.equal(page.logs.filter((line) => line.endsWith("WebHallOb.start")).length, 1);
  assert.equal(page.opens.length, 1);
});

test("hundred entry uses the normal host room returned by hall", () => {
  const page = browser();
  page.setLoader((name, _progress, done) => done(null, { name }));
  page.open(700000, 19);
  page.advance(5000);
  assert.deepEqual(
    page.loads,
    [],
    "wait for original Bairen initialization, even on a slow connection",
  );
  page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(200);
  assert.deepEqual(page.loads, ["gameHoldem"]);
  assert.deepEqual(page.runs, ["gameHoldem"]);
  assert.ok(page.loaded.some((message) => message.type === "gameLoaded"));
});

test("in-game field changes load each newly prepared scene in the same iframe", () => {
  const page = browser();
  page.setLoader((name, _progress, done) => done(null, { name }));
  page.open(700000, 19);
  page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(200);
  page.requestScene({ module: "Zjh", scene: "gameZjh" });
  page.advance(200);
  page.requestScene({ module: "Qznn", scene: "Qznn" });
  page.advance(200);
  assert.deepEqual(page.runs, ["gameHoldem", "gameZjh", "Qznn"]);
  page.requestScene({ module: "Qznn", scene: "Qznn" });
  page.advance(200);
  assert.equal(page.runs.length, 3, "same scene notifications must not reset a live game");
  page.setScene("webHallOb");
  page.advance(200);
  const count = page.runs.length;
  page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(1000);
  assert.equal(page.runs.length, count, "retired field-switch callbacks cannot reopen a game");
});

test("field change also loads when the original client completed the first scene before the dev bridge", () => {
  const page = browser();
  page.setLoader((name, _progress, done) => done(null, { name }));
  page.open(700000, 19);
  page.setScene("gameHoldem");
  page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(200);
  assert.deepEqual(page.runs, []);
  page.requestScene({ module: "Zjh", scene: "gameZjh" });
  page.advance(200);
  assert.deepEqual(page.runs, ["gameZjh"]);
});

test("a direct hundred room never forces an incompatible Holdem scene", () => {
  const page = browser();
  page.open(1000001, 50);
  page.advance(1000);
  assert.deepEqual(page.loads, []);
  assert.deepEqual(page.runs, []);
});

test("idle hall never starts an empty delivery or timeout", () => {
  const page = browser();
  page.advance(60000);
  assert.equal(page.opens.length, 0);
  assert.equal(page.loads.length, 0);
  assert.deepEqual(
    page.logs.filter((line) => /deliver (empty|timeout|wait)/.test(line)),
    [],
  );
});

test("delivery deadline begins with a request, reports once, and resets for the next request", () => {
  const page = browser({ handler: false });
  page.advance(60000);
  page.open(700000);
  page.advance(7999);
  assert.equal(page.logs.filter((line) => /deliver timeout/.test(line)).length, 0);
  page.advance(60001);
  assert.equal(page.logs.filter((line) => /deliver timeout/.test(line)).length, 1);
  assert.equal(page.logs.filter((line) => /deliver wait WebHallOb/.test(line)).length, 1);
  page.setHandler(() => {});
  page.advance(1000);
  assert.equal(page.opens.length, 0, "expired requests stop retrying");
  page.open(700001);
  page.advance(60000);
  assert.deepEqual(
    page.opens.map((value) => value.joinRoom.roomId),
    [700001],
  );
  assert.equal(page.opens[0].joinRoom.isOb, true);
  assert.equal(page.logs.filter((line) => /deliver timeout/.test(line)).length, 1);
});

test("a handler that becomes available before the deadline receives the pending request once", () => {
  const page = browser({ handler: false });
  page.open(700000);
  page.advance(6000);
  page.setHandler(() => {});
  page.advance(60000);
  assert.equal(page.opens.length, 1);
  assert.equal(page.logs.filter((line) => /deliver timeout/.test(line)).length, 0);
});

test("handler failures have bounded retries and do not repeat identical errors", () => {
  const page = browser();
  page.setHandler(() => {
    throw new Error("handler unavailable");
  });
  page.open(700000);
  page.advance(8000);
  const attempts = page.opens.length;
  assert.ok(attempts > 1);
  page.advance(60000);
  assert.equal(page.opens.length, attempts);
  assert.equal(page.logs.filter((line) => /handleOpenGame err/.test(line)).length, 1);
  assert.equal(page.logs.filter((line) => /deliver timeout/.test(line)).length, 1);
});

test("original Cocos startup can consume the early cache without duplicate delivery", () => {
  const page = browser({ early: true, nativeStart: true });
  // The request arrives before the waiting scene; the original start takes it.
  page.setScene("launch");
  page.open(700000);
  page.advance(40);
  page.setScene("webHallOb");
  page.advance(60000);
  assert.equal(page.opens.length, 1, "only original startup handles the cached request");
  assert.equal(page.opens[0].joinRoom.isOb, true);
  assert.equal(page.window.__webHallEarly.peek().openGame, null);
  assert.equal(page.logs.filter((line) => /deliver timeout/.test(line)).length, 0);
});

test("returning to the hall retires pending work and permits another entry", () => {
  const page = browser();
  page.setHandler(() => {
    page.setScene("gameHoldem");
    page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  });
  page.open(700000, 19);
  page.advance(200);
  const initialLoaded = page.loaded.length;
  assert.ok(initialLoaded > 0);
  page.setScene("webHallOb");
  page.advance(60000);
  assert.equal(page.loaded.length, initialLoaded, "old gameLoaded retries stay retired");
  assert.equal(page.opens.length, 1);
  assert.equal(page.loads.length, 0, "returning must not load the old game");
  assert.equal(page.logs.filter((line) => /deliver (empty|timeout)/.test(line)).length, 0);
  page.open(700001, 19);
  page.advance(2000);
  assert.deepEqual(
    page.opens.map((value) => value.joinRoom.roomId),
    [700000, 700001],
  );
  assert.ok(page.loaded.length > initialLoaded, "new entry has its own gameLoaded notifications");
});

test("returning WebHallOb retires an unconsumed startup cache before its native take can reopen the old game", () => {
  const page = browser({ early: true });
  page.open(700000, 19);
  page.advance(200);
  assert.equal(page.opens.length, 1);
  assert.equal(
    page.window.__webHallEarly.peek().openGame.value.joinRoom.roomId,
    700000,
    "fallback delivery leaves the original native startup cache pending",
  );
  page.setScene("gameHoldem");
  page.advance(200);
  page.setScene("webHallOb");
  // Native start may run before the next 200ms dev bridge poll.
  const cached = page.window.__webHallEarly.take();
  assert.equal(cached.openGame, null);
  page.advance(200);
  assert.equal(page.opens.length, 1, "old Holdem must not log in again after exit");
  page.open(61010026, 61);
  page.advance(200);
  assert.deepEqual(
    page.opens.map((value) => value.joinRoom.roomId),
    [700000, 61010026],
  );
});

test("a fresh scratch request arriving immediately after return remains deliverable before the startup cache is taken", () => {
  const page = browser({ early: true });
  page.open(700000, 19);
  page.advance(200);
  page.setScene("gameHoldem");
  page.advance(200);
  page.setScene("webHallOb");
  page.open(63010026, 63);
  const cached = page.window.__webHallEarly.take();
  assert.equal(cached.openGame.value.joinRoom.roomId, 63010026);
});

test("old asynchronous scene loads cannot run after exit or a subsequent entry", () => {
  const page = browser();
  let complete;
  page.setLoader((_name, _progress, done) => {
    complete = done;
  });
  page.open(700000, 19);
  page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(200);
  assert.equal(page.loads.length, 1);
  page.setScene("gameHoldem"); // The original client finishes entering first.
  page.advance(200);
  page.setScene("webHallOb");
  page.advance(200);
  const loadedBefore = page.loaded.length;
  complete(null, { name: "gameHoldem" });
  assert.equal(page.runs.length, 0);
  assert.equal(page.loaded.length, loadedBefore);
  page.open(700001);
  page.advance(0);
  complete(null, { name: "gameHoldem" });
  assert.equal(page.runs.length, 0, "old completion cannot be adopted by a newer request");
  assert.deepEqual(
    page.opens.map((value) => value.joinRoom.roomId),
    [700000, 700001],
  );
});

test("a stale SceneManager promise cannot run an old scene after returning", async () => {
  const page = browser();
  let resolveLoad;
  let runs = 0;
  const manager = {
    loadScene: () =>
      new Promise<any>((resolve: (value?: any) => void) => {
        resolveLoad = resolve;
      }),
    runScene: () => {
      runs += 1;
    },
  };
  page.window.__require = () => ({ default: { instance: manager } });
  page.open(700000, 19);
  page.requestScene({ module: "Holdem", scene: "gameHoldem" });
  page.advance(200);
  assert.equal(typeof resolveLoad, "function");
  page.setScene("gameHoldem");
  page.advance(200);
  page.setScene("webHallOb");
  page.advance(200);
  resolveLoad({ scene: "gameHoldem" });
  await new Promise<any>((resolve: (value?: any) => void) => setImmediate(resolve));
  assert.equal(runs, 0);
  page.advance(60000);
  assert.equal(page.logs.filter((line) => /deliver (empty|timeout)/.test(line)).length, 0);
});
