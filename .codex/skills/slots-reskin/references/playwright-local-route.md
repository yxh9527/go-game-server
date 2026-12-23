# Playwright 本地资源拦截模板

适用：页面地址仍是线上 URL，但页面希望加载本地导出的 `tmpTest` 资源，同时 API 保持真实请求。不要依赖 `localhost` 静态端口；如果必须用本地端口，先单独验证其 devPatch/testOnline 路径，避免把异常页面展示给用户。

## 完整流程

```js
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(process.cwd());
const FILES = path.join(ROOT, "tmpTest/84/files/static.eajzzxhro.com");
const ENTRY = path.join(ROOT, "tmpTest/84/entry");
const ENTRY_URL = "https://m.eajzzxhro.com/84/index.html?" + PARAMS;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

function localFile(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\//, "");
  return path.join(FILES, rel);
}

function fulfillFile(route, file) {
  if (!fs.existsSync(file)) {
    return route.fulfill({ status: 404, body: "" });
  }
  return route.fulfill({
    status: 200,
    contentType: MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
    body: fs.readFileSync(file),
  });
}

const browser = await chromium.launch({ headless: false, channel: "chrome" });
const context = await browser.newContext();
await context.route("**/*", async route => {
  const u = new URL(route.request().url());

  // 入口页：返回本地 entry/index.html，并注入品牌脚本
  if (u.hostname === "m.eajzzxhro.com") {
    if (u.pathname === "/84/index.html" || u.pathname === "/84/") {
      const html = fs.readFileSync(path.join(ENTRY, "index.html"), "utf8")
        .replace("</body>", `${GO_BRAND_PATCH}</body>`);
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: html,
      });
    }
    if (u.pathname === "/loader/04.js") {
      return fulfillFile(route, path.join(ENTRY, "04.js"));
    }
    return fulfillFile(route, localFile(u.pathname));
  }

  // 静态资源：全部按 URL path 落到本地 files 目录
  if (u.hostname === "static.eajzzxhro.com") {
    return fulfillFile(route, localFile(u.pathname));
  }

  // API：继续走真实后端
  if (/^api\./.test(u.hostname)) {
    return route.continue({
      url: `https://api.eajzzxhro.com${u.pathname}${u.search}`,
    });
  }

  return route.continue();
});

const page = await context.newPage();
page.on("console", m => {
  if (m.type() === "error") console.log("[console-error]", m.text().slice(0, 200));
});
page.on("pageerror", e => console.log("[pageerror]", String(e).slice(0, 300)));
await page.goto(ENTRY_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
```

## 验证脚本控制流

1. 轮询 `cc.ENGINE_VERSION`（例如 `2.4.14`）。
2. 截加载页：`/tmp/verify_skin_loading.png`。
3. 轮询 `#__startedButton` 是否存在；存在后点击。
4. 记录 `startAt`，等约 18 秒让游戏进主画面。
5. 截游戏页：`/tmp/verify_skin_game.png`。
6. 需要 headed 展示时，加 `--show`，截图完成后不要关闭浏览器：
   ```js
   console.log("[show] ready");
   await new Promise(() => {});
   ```
   不要在没有 `--show` 的脚本里让进程挂起；否则每次验证都会留下一个浏览器。
7. 结束前打印请求清单（例如写入 `/tmp/local_requested.json`），便于确认 `/84/assets/...`、`/shared/...` 确实来自本地。

## 地址栏与资源来源

- 地址栏：仍是 `https://m.eajzzxhro.com/84/index.html?...`。
- `m.*/84/index.html` 和 `m.*/loader/04.js`：来自 `tmpTest/84/entry/`。
- `static.*/**`：来自 `tmpTest/84/files/static.eajzzxhro.com/**`。
- API：来自真实 `https://api.eajzzxhro.com`。
- 不涉及 `static/client/elec`，也不需要 `11084` 端口。

## 与 localhost 静态服务的区别

- route 拦截方式：地址栏保持线上 URL，不注入 devPatch，不走 `testOnline` 逻辑；已验证能正常出加载页/游戏页。
- `serve_local84.mjs` + `testOnline=1`：会把 API 重写到 `/api-proxy` 并注入 devPatch；这条路径曾出现 `TypeError: Cannot read properties of null (reading 'style')` 后 `eval`/`screenshot` 超时。除非单独验证通过，不要用它向用户展示效果。
