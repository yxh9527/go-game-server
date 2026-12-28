import fs from "node:fs";
import path from "node:path";
import type { IRouter } from "express";
import { browserFunctionSource } from "../../shared/browser-function-source";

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
    const target = local(url);
    const result = open.call(this, method, target, ...args);
    // 旧版 JSON 可明确识别无奖终态。只观察已完成的响应，不更改请求或影响原回调。
    if (/\/game-api\/[^/]+\/v2\/spin(?:\?|$)/i.test(target)) {
      window.dispatchEvent(new Event("slots-spin-start"));
      this.addEventListener("loadend", function () {
        if (this.status !== 200) return;
        let body = this.response;
        if (typeof body === "string") {
          try { body = JSON.parse(body); } catch { return; }
        }
        const state = body?.dt?.si;
        if (!body?.err && state?.nst === 1 && state.st === 1 && state.tw === 0 && state.aw === 0)
          window.dispatchEvent(new Event("slots-no-prize"));
      }, { once: true });
    }
    return result;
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

// 只检查本地试玩启动。独立节点不会触发场景内按钮，也不修改引擎或重放玩家输入。
function checkSlotStartup() {
  const frame = window.frameElement as HTMLIFrameElement | null;
  const attempt = Number(frame?.dataset.slotAttempt ?? 0);
  const english = new URLSearchParams(location.search).get("l") === "en";
  const state = () => (window as Window & {
    System?: { get(name: string): { TransactionStateMachineHandler?: { getState(): string } } | undefined };
  }).System?.get("bvframework")?.TransactionStateMachineHandler?.getState();

  function inputReady() {
    const engine = window.cc;
    if (!engine?.Node || !engine.Event?.EventCustom) return true;
    const probe = new engine.Node();
    let delivered = false;
    probe.once("slot-input-ready", () => { delivered = true; });
    probe.dispatchEvent(new engine.Event.EventCustom("slot-input-ready", false));
    probe.destroy();
    return delivered;
  }

  // 游戏已经开始后，只有玩家确认才能离开。不要模拟 Spin、跳过动画或改变交易状态。
  function offerReentry() {
    if (document.getElementById("slot-reentry")) return;
    const panel = document.createElement("div");
    panel.id = "slot-reentry";
    panel.setAttribute("role", "alert");
    panel.style.cssText = "position:fixed;top:12%;left:10%;right:10%;z-index:2147483647;background:#10131df2;color:white;text-align:center;padding:16px;border-radius:12px;font:15px/1.5 sans-serif";
    const message = document.createElement("p");
    message.textContent = english ? "Game not responding. Reopening may finish the current round." : "游戏响应异常，重新进入可能会结清当前局。";
    panel.append(message);
    const cancel = document.createElement("button");
    cancel.textContent = english ? "Keep waiting" : "继续等待";
    cancel.onclick = () => panel.remove();
    panel.append(cancel);
    if (frame?.dataset.slotAttempt !== undefined) {
      const reopen = document.createElement("button");
      reopen.textContent = english ? "Reopen" : "重新进入";
      reopen.onclick = event => {
        if (!event.isTrusted) return;
        reopen.disabled = true;
        parent.postMessage({ type: "slot-reopen" }, location.origin);
      };
      panel.append(reopen);
    }
    for (const button of panel.querySelectorAll("button"))
      button.style.cssText = "margin:12px 4px 0;padding:10px;border-radius:6px;color:#10131d;background:white;font:inherit;cursor:pointer";
    document.body.append(panel);
  }

  function unavailable(reason: string) {
    console.warn("[slots]", reason, { attempt });
    const notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:#10131de6;color:white;text-align:center;padding:32px";
    const retry = frame?.dataset.slotAttempt !== undefined && attempt < 2;
    if (!retry) return offerReentry();
    notice.textContent = english ? "Restarting game…" : "正在重新进入游戏…";
    document.body.append(notice);
    parent.postMessage({ type: "slot-startup-failed" }, location.origin);
  }

  // 开始页出现时先验收派发链；只在玩家离开开始页后计 setup 超时。
  let started = false;
  let timer = 0;
  const observer = new MutationObserver(() => {
    const start = document.getElementById("__startedButton") ?? document.getElementById("get-started-text");
    if (!started && start) {
      started = true;
      if (!inputReady()) {
        observer.disconnect();
        unavailable("input dispatch unavailable");
      }
    } else if (started && !start) {
      observer.disconnect();
      const deadline = performance.now() + 6000;
      timer = window.setInterval(() => {
        const current = state();
        if (current === "setup" && performance.now() < deadline) return;
        clearInterval(timer);
        if (current === "setup") unavailable("setup stalled");
        else if (current === "idle" && !inputReady()) unavailable("input dispatch unavailable");
        else window.addEventListener("pointerup", checkInput, true);
      }, 250);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // 已进入游戏后禁止自动重进（GameInfo 会结清进行中的局）。只在实际画布点击无状态变化时诊断。
  function checkInput(event: PointerEvent) {
    if (!event.isTrusted || event.target !== window.cc?.game?.canvas || state() !== "idle") return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (state() !== "idle" || inputReady()) return;
      offerReentry();
    }, 500);
  }

  let prizeTimer = 0;
  window.addEventListener("slots-spin-start", () => {
    clearTimeout(prizeTimer);
    document.getElementById("slot-reentry")?.remove();
  });
  window.addEventListener("slots-no-prize", () => {
    prizeTimer = window.setTimeout(() => {
      if (state() === "prize") offerReentry();
    }, 30_000);
  });
}

const startupCheck = `<script>(${browserFunctionSource(checkSlotStartup)})();</script>`;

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
            () => startupCheck + '<script src="/common/go_brand_patch.js"></script></body>',
          );
        modified = current;
      }
      res.type("html").send(html);
    });
  }
}
