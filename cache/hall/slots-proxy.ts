import http from "node:http";
import type { IRouter } from "express";
import type { HallHttpRuntime } from "../../hall/src/types";

export function mountSlotsProxy(
  app: IRouter,
  target: string,
  log: HallHttpRuntime["log"],
  timeoutMs = 10000,
) {
  const url = new URL("http://" + target);
  app.post(/^\/(?:web-api|game-api)\//, (req, res) => {
    // 会话依赖页面的 Host 和 Cookie。仅转发游戏业务所需的头。
    const origin = req.get("origin");
    if (
      origin &&
      origin !== "http://" + req.get("host") &&
      origin !== "https://" + req.get("host")
    ) {
      res.sendStatus(403);
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const name of ["host", "content-type", "content-length", "content-encoding", "cookie"]) {
      const value = req.get(name);
      if (value) headers[name] = value;
    }
    // Node 的 URL 重载会正确处理 IPv6 字面量；path 原样保留编码及查询串。
    const upstream = http.request(
      url,
      { method: "POST", path: req.originalUrl, headers },
      (response) => {
        if (res.destroyed || res.writableEnded) return response.destroy();
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.once("error", fail);
        response.pipe(res);
      },
    );
    function fail(error: Error) {
      if (res.destroyed || res.writableEnded) return;
      log.error("slots upstream request failed", req.path, error);
      if (res.headersSent) res.destroy();
      else res.sendStatus(502);
    }
    // 覆盖 DNS、连接和上游响应等待。不要在超时后自动重发下注。
    const deadline = setTimeout(() => {
      fail(new Error("slots upstream timeout"));
      upstream.destroy();
    }, timeoutMs);
    upstream.once("error", fail);
    res.once("close", () => {
      clearTimeout(deadline);
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  });
}
