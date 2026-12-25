import express from "express";
import type { NextFunction } from "express";
import { loadGameRoutes } from "../../shared/rpc/game-routes";
import { releaseHttpHandler } from "../../shared/http-release";
import type { GameRuntime } from "../../shared/types";
import { createHttpHandlers } from "./http-handlers";
import type { HallHttpError, HallHttpRequest, HallHttpResponse, HallHttpRuntime } from "./types";

export async function createApp(rawRuntime: GameRuntime) {
  const runtime = rawRuntime as unknown as HallHttpRuntime;
  const financeRoutes = await loadGameRoutes(rawRuntime);
  // Only boot populates the resident stores. A new router sees current Pub/Sub data.
  for (const [kind, method] of [
    ["awards", "listAwards"],
    ["blinds", "listBlinds"],
  ] as const) {
    if (!runtime.rpc?.lobby?.[method]) continue;
    try {
      runtime.matchStore.replaceMetadata({ [kind]: await runtime.rpc.lobby[method]() });
    } catch (error) {
      runtime.log.error("load tournament metadata failed", kind, (error as HallHttpError).message);
    }
  }

  const app = express();
  if (runtime.env === "dev" && runtime.config.slots_server) {
    // 本地没有 nginx；生产包不包含 cache 下的开发代理。
    const { mountSlotsProxy } = await import("../../cache/hall/slots-proxy");
    mountSlotsProxy(app, runtime.config.slots_server, runtime.log);
  }
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Vary", "Origin");
    } else {
      res.set("Access-Control-Allow-Origin", "*");
    }
    res.set("Access-Control-Allow-Credentials", "true");
    res.set(
      "Access-Control-Allow-Headers",
      req.headers["access-control-request-headers"] ||
        "Content-Type, Authorization, X-Requested-With, token",
    );
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  const args = [runtime, financeRoutes] as const;
  app.use(
    releaseHttpHandler(
      "hall/src/http-handlers.ts",
      runtime.env === "prod",
      await createHttpHandlers(...args),
      args,
      { before: express.json({ limit: "1mb" }), log: rawRuntime.log },
    ),
  );
  app.use((err: unknown, req: HallHttpRequest, res: HallHttpResponse, next: NextFunction) => {
    runtime.log.error(err);
    if (res.headersSent) return next(err);
    const { status, headers } = err as { status?: number; headers?: Record<string, string> };
    if (
      (req.method === "GET" || req.method === "HEAD") &&
      typeof status === "number" &&
      status >= 400 &&
      status < 500
    ) {
      // sendFile 的 Range 错误通过 headers 提供真实的 Content-Range。
      if (headers) res.set(headers);
      res.sendStatus(status);
      return;
    }
    res
      .status(500)
      .json({ msgCode: 500, errMsg: (err as HallHttpError).message || "error", data: null });
  });
  return app;
}
