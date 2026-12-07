import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HallProxyLogger } from "./types";

export function isGameStaticHost(hostHeader: unknown): boolean {
  const name = String(hostHeader || "").split(":")[0];
  return name === "www.localhost" || name.startsWith("www.") || name.startsWith("game-h5.");
}

export function isHallApiPath(url: unknown): boolean {
  const pathName = String(url || "").split("?")[0];
  return pathName === "/api" || pathName.startsWith("/api/");
}

export function proxyToClientWeb(
  req: IncomingMessage,
  res: ServerResponse,
  target: string,
  log: HallProxyLogger = console,
  { assetOnly = false } = {},
): void {
  const url = new URL("http://" + target);
  const headers = assetOnly
    ? Object.fromEntries(
        Object.entries(req.headers).filter(([key]) =>
          [
            "accept",
            "accept-encoding",
            "if-modified-since",
            "if-none-match",
            "if-range",
            "range",
          ].includes(key),
        ),
      )
    : { ...req.headers, host: url.host };
  const upstream = http.request(
    {
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: Number(url.port || 80),
      path: req.url,
      method: req.method,
      headers,
    },
    (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", (err) => {
    log.error?.("[hall] client-web proxy", err.message);
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end("game static site unavailable");
    }
  });
  if (assetOnly) {
    upstream.setTimeout(5000, () => upstream.destroy(new Error("client-web asset timeout")));
    res.once("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.end();
  } else req.pipe(upstream);
}
