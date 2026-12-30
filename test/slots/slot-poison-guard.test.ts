import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import express from "express";
import { mountDevSlots } from "../../cache/client-web/slots";
import { mountHallAssets } from "../../shared/hall-assets";
import { injectSlotEntry } from "../../shared/slot-entry";
import {
  injectSlotPoisonGuard,
  slotPoisonGuardScript,
  stripJsComments,
} from "../../shared/slot-poison-guard";

const staticRoot = fileURLToPath(new URL("../../static", import.meta.url));
const slotsRoot = path.join(staticRoot, "client/slots");

test("stripJsComments 保留字符串、模板和正则，只删注释", () => {
  const source = [
    'const url = "http://x/*y*/z"; // line note',
    "const re = /\\/\\/[/*]/g; /* block note */",
    "const value = a / b; // divide",
    "const tpl = `keep // inside`;",
    "a/*join*/b",
    "return/*\n*/value",
  ].join("\n");
  const stripped = stripJsComments(source);
  assert.ok(!stripped.includes("line note"));
  assert.ok(!stripped.includes("block note"));
  assert.ok(!stripped.includes("divide"));
  assert.ok(!stripped.includes("join"));
  assert.ok(stripped.includes('"http://x/*y*/z"'));
  assert.ok(stripped.includes("/\\/\\/[/*]/g"));
  assert.ok(stripped.includes("`keep // inside`"));
  assert.ok(stripped.includes("a b"), "块注释替换为空格，避免 token 粘连");
  assert.ok(stripped.includes("return\nvalue"), "带换行的块注释保留换行，避免改变 ASI");
});

test("公共防毒脚本去掉注释后仍可执行", () => {
  const raw = fs.readFileSync(path.join(slotsRoot, "common/slots-poison-guard.js"), "utf8");
  assert.match(raw, /@mobiledev\/opus/);
  const stripped = slotPoisonGuardScript(slotsRoot);
  assert.ok(!/[\u4e00-\u9fff]/.test(stripped));
  assert.ok(!stripped.includes("/*"));
  assert.ok(!stripped.includes("// "));
  assert.ok(stripped.includes("/blob:/g"));
  assert.ok(stripped.includes("window.__slotsPoisonGuard = true;"));
  assert.ok(stripped.includes("__slotsNoPoison"));
  assert.ok(stripped.includes("guardGameContext"));
  assert.ok(stripped.includes("Alert.Show"));
  assert.ok(stripped.includes("Game.StopAutoplay"));
  assert.ok(stripped.includes("pendingStops"));
  assert.ok(stripped.includes("releasePendingStops"));
  assert.ok(!stripped.includes('stack.indexOf("K3D")'));
  assert.ok(!stripped.includes('stack.indexOf("m0a")'));
  assert.ok(stripped.includes('General.DemoMessage'));
  assert.ok(stripped.includes("__slotsDemoGuardDismissed"));
  assert.ok(stripped.includes("__slotsDemoStopAutoplaySuppressed"));
  new Function(stripped);
});

test("试玩弹窗同步调用链会取消 StopAutoplay，手动停止仍转发", async () => {
  const stripped = slotPoisonGuardScript(slotsRoot);
  const forwarded: string[] = [];
  const timers: (() => void)[] = [];
  let demoResponse: unknown;
  const context = {
    emit(type: string, _payload?: unknown, done?: unknown) {
      forwarded.push(type);
      if (type === "Alert.Show" && typeof done === "function") done({ response: 1 });
    },
  };
  const shell = {
    getGameContext: () => context,
    I18n: { t: (key: string) => (key === "General.DemoMessage" ? "您正处于试玩模式" : key) },
  };
  let interval: (() => void) | undefined;
  const windowObject: Record<string, unknown> = {
    shell,
    addEventListener() {},
  };
  vm.runInNewContext(stripped, {
    window: windowObject,
    setInterval(fn: () => void) {
      interval = fn;
      return 1;
    },
    clearInterval() {},
    setTimeout(fn: () => void) {
      timers.push(fn);
      return timers.length;
    },
  });
  interval?.();
  const emit = context.emit;
  emit("Game.StopAutoplay");
  emit("Alert.Show", { content: "您正处于试玩模式" }, (value: unknown) => {
    demoResponse = value;
  });
  await Promise.resolve();
  while (timers.length > 0) timers.shift()?.();
  assert.deepEqual(forwarded, []);
  assert.equal((demoResponse as { response?: unknown } | undefined)?.response, 0);
  assert.equal(windowObject.__slotsDemoStopAutoplaySuppressed, 1);
  assert.equal(windowObject.__slotsDemoGuardDismissed, 1);

  emit("Game.StopAutoplay");
  await Promise.resolve();
  assert.deepEqual(forwarded, ["Game.StopAutoplay"]);
});

test("所有游戏入口渲染时内联去注释的公共防毒脚本", () => {
  const ids = fs
    .readdirSync(slotsRoot)
    .filter((id) => /^\d+$/.test(id) && fs.existsSync(path.join(slotsRoot, id, "index.html")));
  assert.equal(ids.length, 26);
  for (const id of ids) {
    const html = fs.readFileSync(path.join(slotsRoot, id, "index.html"), "utf8");
    const injected = injectSlotPoisonGuard(html, slotsRoot);
    assert.match(injected, /<head><script id="slots-poison-guard">\n\(function \(\) \{/, id);
    assert.equal(injected.split('id="slots-poison-guard"').length - 1, 1, id);
    assert.ok(!injected.includes("@mobiledev/opus"), id);
    assert.equal(injectSlotPoisonGuard(injected, slotsRoot), injected);
  }
});

test("开发与生产渲染的游戏入口都内联去注释后的防毒脚本", async (t) => {
  for (const mount of ["dev", "hall"] as const) {
    for (const apiOrigin of [undefined, "https://slots-api.example:9443"] as const) {
      const app = express();
      if (mount === "dev") mountDevSlots(app, staticRoot, apiOrigin);
      else mountHallAssets(app, staticRoot, undefined, false, apiOrigin);
      const server = app.listen(0, "127.0.0.1");
      t.after(() => server.close());
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const origin = `127.0.0.1:${address.port}`;
      for (const page of ["/60/index.html", "/slots/60/index.html"]) {
        const response = await fetch(
          `http://${origin}${page}?l=zh&ot=local&btt=2&or=${encodeURIComponent("//" + origin)}`,
        );
        assert.equal(response.status, 200);
        const html = await response.text();
        assert.match(html, /<head><script id="slots-poison-guard">\n\(function \(\) \{/);
        assert.ok(!html.includes("@mobiledev/opus"));
        assert.ok(html.includes("window.__slotsPoisonGuardDone = true;"));
        const apiScript = html.match(/<script id="slots-api-origin">([\s\S]*?)<\/script>/)?.[1];
        assert.ok(apiScript);
        assert.doesNotMatch(apiScript, /['"]api\./);
        assert.ok(apiScript.includes(`const configured = ${apiOrigin ? JSON.stringify(apiOrigin) : "null"};`));
        if (mount === "dev") {
          assert.match(html, /<script id="slots-spin-observer">/);
          assert.match(html, /\/common\/go_brand_loader\.js/);
          assert.match(html, /\/common\/go_brand_patch\.js/);
          assert.match(html, /slot-reentry/);
        } else {
          assert.doesNotMatch(html, /slots-spin-observer|slot-reentry|go_brand_loader\.js|go_brand_patch\.js/);
        }
      }
    }
  }
});

test("入口 API 入口可按配置自由设置，缺省使用页面同源", () => {
  for (const [apiOrigin, expected] of [
    [undefined, "https://game.example.com"],
    ["https://api.example.com/", "https://api.example.com"],
    ["http://127.0.0.1:9748", "http://127.0.0.1:9748"],
  ] as const) {
    const html = injectSlotEntry("<head></head><body></body>", slotsRoot, { apiOrigin });
    const script = html.match(/<script id="slots-api-origin">([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script);
    assert.doesNotMatch(script, /['"]api\./);
    assert.doesNotMatch(script, /new URL\(/);
    const configured = apiOrigin ? JSON.stringify(new URL(apiOrigin).origin) : "null";
    assert.equal(script.includes(`const configured = ${configured};`), true);
    const urls: string[] = [];
    class XHR {
      open(_method: string, url: string) {
        urls.push(url);
      }
    }
    class Request {
      url: string;
      constructor(url: string) {
        this.url = url;
      }
    }
    const window: {
      XMLHttpRequest: typeof XHR;
      Request: typeof Request;
      fetch: (input: string) => string;
      __GOGAME_SLOTS_API_ORIGIN__?: string;
    } = { XMLHttpRequest: XHR, Request, fetch: (input: string) => input };
    const location = { href: "https://game.example.com/60/index.html", origin: "https://game.example.com" };
    vm.runInNewContext(script, { window, XMLHttpRequest: XHR, Request, URL, location });
    assert.equal(window.__GOGAME_SLOTS_API_ORIGIN__, expected);
    new XHR().open("POST", "https://api.0.0.1:11042/web-api/auth/session/v2/verifySession");
    assert.equal(urls[0], `${expected}/web-api/auth/session/v2/verifySession`);
    new XHR().open("POST", "https://api.legacy.example/game-api/example/v2/spin?sid=1");
    assert.equal(urls[1], `${expected}/game-api/example/v2/spin?sid=1`);
    const request = new window.Request("https://api.legacy.example/web-api/auth/session/v2/verifySession");
    assert.equal(request.url, `${expected}/web-api/auth/session/v2/verifySession`);
    assert.equal(
      window.fetch("/game-api/example/v2/gameinfo"),
      apiOrigin ? `${expected}/game-api/example/v2/gameinfo` : "/game-api/example/v2/gameinfo",
    );
    for (const url of [
      "https://api.legacy.example/static/a.js",
      "https://other.example/web-api-not/foo",
      "/common/go_brand_patch.js",
    ]) {
      new XHR().open("POST", url);
      assert.equal(urls.at(-1), url);
      assert.equal(window.fetch(url), url);
    }
  }
  assert.throws(() => injectSlotEntry("<head></head>", slotsRoot, { apiOrigin: "https://api.example.com/path" }));
});

test("静态多平台脚本不再生成 api. 子域名，读取入口配置", () => {
  const source = fs.readFileSync(path.join(slotsRoot, "common/multi-platform/multi-dock.js"), "utf8");
  assert.doesNotMatch(source, /apiHostFromHost/);
  assert.ok(!source.includes("'//api.'"));
  assert.ok(source.includes("window.__GOGAME_SLOTS_API_ORIGIN__"));
  assert.ok(source.includes("return location.origin;"));
});
