import { injectSlotPoisonGuard } from "./slot-poison-guard";

export interface SlotEntryOptions {
  /** 可选电子游戏 API 入口 origin；缺省使用页面同源。 */
  apiOrigin?: string;
  /** 开发壳额外注入的 <head> 脚本。 */
  headScript?: string;
}

function validateOrigin(origin: string): string {
  const url = new URL(origin);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error(`Invalid slots API origin: ${origin}`);
  return url.origin;
}

// 游戏脚本可能自行拼接 API 主机。入口在这里把 API 路径统一改到配置的公开入口；
// 未配置时使用页面同源，不再根据当前 host 推导前缀。
export function slotApiScript(apiOrigin?: string): string {
  const configured = apiOrigin ? JSON.stringify(validateOrigin(apiOrigin)).replaceAll("<", "\\u003c") : "null";
  return String.raw`<script id="slots-api-origin">
(() => {
  const configured = ${configured};
  const endpoint = configured || location.origin;
  window.__GOGAME_SLOTS_API_ORIGIN__ = endpoint;
  function rewrite(url) {
    if (typeof url !== "string") return url;
    let rest = url;
    const absolute = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]*(.*)$/i.exec(url);
    if (absolute) {
      rest = absolute[1] || "/";
      if (rest.charAt(0) !== "/") rest = "/" + rest;
    } else if (url.charAt(0) !== "/") {
      return url;
    }
    const path = rest.split(/[?#]/, 1)[0];
    if (path !== "/web-api" && path !== "/game-api" &&
        path.indexOf("/web-api/") !== 0 && path.indexOf("/game-api/") !== 0) return url;
    if (!absolute && endpoint === location.origin) return url;
    return endpoint + rest;
  }
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    return open.call(this, method, rewrite(url), ...args);
  };
  window.Request = new Proxy(window.Request, {
    construct(target, args, newTarget) {
      if (args.length > 0) args[0] = rewrite(args[0]);
      return Reflect.construct(target, args, newTarget);
    },
  });
  const request = window.fetch.bind(window);
  window.fetch = (input, init) => request(rewrite(input), init);
})();
</script>`;
}

/** 生产也需要的入口注入：API 入口改写 + 反调试毒药防护；开发壳可再附带自己的 head 脚本。 */
export function injectSlotEntry(html: string, slotsRoot: string, options: SlotEntryOptions = {}): string {
  const scripts = slotApiScript(options.apiOrigin) + (options.headScript ?? "");
  return injectSlotPoisonGuard(html.replace("<head>", () => "<head>" + scripts), slotsRoot);
}
