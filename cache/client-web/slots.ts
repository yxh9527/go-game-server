import fs from "node:fs";
import path from "node:path";
import type { IRouter } from "express";

// 壳将主机首段替换成 api。这个地址不是有效 URL，必须在浏览器解析之前改写。
const localApi = String.raw`<script>
(() => {
  const { hostname, host, origin } = location;
  if (hostname !== 'localhost' && !hostname.endsWith('.localhost') && !/^\d+(?:\.\d+){3}$/.test(hostname)) return;
  const apiHosts = new Set(['api.' + host, 'api.' + host.slice(host.indexOf('.') + 1)]);
  function local(url) {
    const match = /^(?:https?:)?\/\/([^/]+)(\/(?:web-api|game-api)\/.*)$/.exec(String(url));
    return match && apiHosts.has(match[1]) ? origin + match[2] : url;
  }
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    return open.call(this, method, local(url), ...args);
  };
  window.Request = new Proxy(window.Request, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'string') args[0] = local(args[0]);
      return Reflect.construct(target, args, newTarget);
    },
  });
  const request = window.fetch.bind(window);
  window.fetch = (input, init) => request(typeof input === 'string' ? local(input) : input, init);
})();
</script>`;

// 原版部分客户端在快速刷新后偶发 setup→idle 过渡未完成，Spin 按钮一直不可交互；
// 本地 dev 壳检测到“已离开开始界面但 TSM 仍停在 setup”超过 6 秒时自动刷新恢复。
const recoveryWatchdog = String.raw`<script>
(() => {
  let sawStart = false;
  let stuckSince = 0;
  const startedAt = Date.now();
  window.addEventListener("click", function () {
    try {
      if (((document.body && document.body.innerText) || "").includes("开始")) sawStart = true;
    } catch {}
  }, true);
  function tick() {
    if (Date.now() - startedAt > 180000) return;
    try {
      const text = (document.body && document.body.innerText) || "";
      if (text.includes("开始")) {
        sawStart = true;
        stuckSince = 0;
      } else if (sawStart) {
        const bv = window.System && window.System.get && window.System.get("bvframework");
        const tsm = bv && bv.TransactionStateMachineHandler;
        const state = tsm && tsm.getState && tsm.getState();
        if (state === "setup") {
          if (!stuckSince) stuckSince = Date.now();
          if (Date.now() - stuckSince > 6000) {
            const key = "slots-recover:" + location.pathname;
            const last = Number(sessionStorage.getItem(key) || 0);
            if (Date.now() - last > 15000) {
              sessionStorage.setItem(key, String(Date.now()));
              location.reload();
              return;
            }
          }
        } else {
          stuckSince = 0;
        }
      }
    } catch {}
    setTimeout(tick, 500);
  }
  setTimeout(tick, 1000);
})();
</script>`;

export function mountDevSlots(app: IRouter, staticRoot: string) {
  const root = path.join(staticRoot, "client/slots");
  if (!fs.existsSync(root)) return;
  const read = (name: string) => fs.readFileSync(path.join(root, name), "utf8");
  for (const id of fs.readdirSync(root).filter((name) => /^\d+$/.test(name))) {
    const entry = `/${id}/index.html`;
    const file = path.join(root, entry);
    if (!fs.existsSync(file)) continue;
    let modified = -1;
    let html = "";
    app.get(["/" + id, entry, "/slots/" + id, "/slots" + entry], (req, res) => {
      res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      const params = new URLSearchParams(req.originalUrl.split("?")[1]);
      const origin = "//" + req.get("host");
      if (
        req.path !== entry ||
        !params.has("ot") ||
        !params.has("l") ||
        !params.has("btt") ||
        params.get("or") !== origin
      ) {
        if (!params.has("ot")) params.set("ot", "local");
        if (!params.has("l")) params.set("l", "zh");
        if (!params.has("btt")) params.set("btt", "2");
        params.set("or", origin);
        return res.redirect(entry + "?" + params);
      }
      const current = fs.statSync(file).mtimeMs;
      if (modified !== current) {
        html = read(entry)
          .replace("<head>", () => "<head>" + localApi)
          .replace("</head>", () => read("common/go_loader_head.html") + "</head>")
          .replace('<script id="main-script"', (tag) => read("common/go_loader_body.html") + tag)
          .replace(
            "</body>",
            () => recoveryWatchdog + '<script src="/common/go_brand_patch.js"></script></body>',
          );
        modified = current;
      }
      res.type("html").send(html);
    });
  }
}
