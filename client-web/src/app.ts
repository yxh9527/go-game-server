import path from "node:path";
import express from "express";
import type { Application, NextFunction, Request, Response } from "express";
import type { Logger } from "../../shared/types";
import { clientVersion, staticRoot as defaultStaticRoot } from "../../shared/client-version";
import { env } from "../../shared/rpc/env";
import { releaseHttpHandler } from "../../shared/http-release";
import { createHttpHandlers } from "./http-handlers";

export { clientVersion };

export function createClientApp(log: Logger = console, staticRoot = defaultStaticRoot): Application {
  const app = express();
  const version = clientVersion(path.join(staticRoot, "client"));
  const clientDir = path.join(staticRoot, "client", version);

  // Local resource overrides (for example x-switch redirects) retain the
  // original page's origin. These public assets need no cookies or credentials.
  if (env.isDev)
    app.use((req, res, next) => {
      res.set("Access-Control-Allow-Origin", "*");
      res.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      if (req.method === "OPTIONS") {
        const headers = req.headers["access-control-request-headers"];
        if (headers) {
          res.set("Access-Control-Allow-Headers", headers);
          res.vary("Access-Control-Request-Headers");
        }
        res.status(204).end();
        return;
      }
      next();
    });

  const args = [version, clientDir, staticRoot] as const;
  app.use(
    releaseHttpHandler("client-web/src/http-handlers.ts", !env.isDev, createHttpHandlers(...args), args, { log }),
  );
  if (log !== console) {
    app.use((error: unknown, _req: Request, _res: Response, next: NextFunction) => {
      log.error(error);
      next(error); // Express still owns status, headers, body and already-sent responses.
    });
  }
  return app;
}
