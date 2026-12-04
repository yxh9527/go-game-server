import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { rel } from "../../shared/hot-import.ts";
import { env } from "../../shared/rpc/env.ts";
import { installHotResolver } from "../../shared/hot-loader.ts";
import { clientVersion, clientEndpointScript } from "../../shared/client-version.ts";
import type { Application, Response } from "express";
import type { ClientDevelopmentPatch, ClientLanguageModule } from "./service-types.ts";
export { clientVersion };
installHotResolver();

const v = new URL(import.meta.url).searchParams.get("v") || "0";
const CLIENT_DEV_PATCH = env.isDev
  ? (await rel<ClientDevelopmentPatch>(import.meta.url, "../../cache/client-web/dev-patch.ts", v))
      .CLIENT_DEV_PATCH
  : "";
const { adaptScratchMultiResponse } = await rel<typeof import("./scratch-multi-response.ts")>(
  import.meta.url,
  "./scratch-multi-response.ts",
  v,
);
const { adaptHoldemReplayResponse } = await rel<typeof import("./holdem-replay-response.ts")>(
  import.meta.url,
  "./holdem-replay-response.ts",
  v,
);
const { adaptPlayerPanelResponse } = await rel<typeof import("./player-panel-response.ts")>(
  import.meta.url,
  "./player-panel-response.ts",
  v,
);
const { adaptRoomUiResponse } = await rel<typeof import("./room-ui-response.ts")>(
  import.meta.url,
  "./room-ui-response.ts",
  v,
);
const { adaptHundredCleanupResponse } = await rel<typeof import("./hundred-cleanup-response.ts")>(
  import.meta.url,
  "./hundred-cleanup-response.ts",
  v,
);

const here = path.dirname(fileURLToPath(import.meta.url));
const staticRoot = path.resolve(here, "../../static");
const LANG_MODULES = ["common", "login", "server", "web", "payment"];

export function langModuleFiles(clientDir: string, name: string): ClientLanguageModule | null {
  const dir = path.join(clientDir, "assets", `holdemGame_zh_cn_${name}`);
  if (!fs.existsSync(dir)) {
    return null;
  }
  const files = fs.readdirSync(dir);
  return {
    dir,
    config: files.find((file) => /^config\.[^.]+\.json$/.test(file)) || null,
    index: files.find((file) => /^index\.[^.]+\.js$/.test(file)) || null,
  };
}

function serveIndex(clientDir: string, res: Response) {
  const file = path.join(clientDir, "index.html");
  let html = fs.readFileSync(file, "utf8");
  html = html.replace("<head>", `<head>${CLIENT_DEV_PATCH}${clientEndpointScript(env.config)}`);
  res.set("Cache-Control", "no-store").type("html").send(html);
}

export function createClientApp(): Application {
  const app = express();
  const version = clientVersion();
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

  app.use("/avator", express.static(path.join(staticRoot, "avator")));
  app.get(["/", `/${version}`, `/${version}/`, `/${version}/index.html`], (_req, res) => {
    serveIndex(clientDir, res);
  });
  app.get(`/${version}/js/webHallEarly.js`, (_req, res) => {
    res
      .set("Cache-Control", "no-store")
      .type("application/javascript")
      .sendFile(path.join(clientDir, "js/webHallEarly.js"));
  });

  const mainDir = path.join(clientDir, "assets/main");
  if (fs.existsSync(mainDir))
    for (const name of fs.readdirSync(mainDir).filter((file) => /^index\.[^.]+\.js$/.test(file))) {
      const file = path.join(mainDir, name);
      let modified = -1,
        adapted: string | undefined;
      app.get(["/" + version + "/assets/main/" + name, "/assets/main/" + name], (_req, res) => {
        const current = fs.statSync(file).mtimeMs;
        if (current !== modified) {
          adapted = adaptHundredCleanupResponse(
            adaptRoomUiResponse(
              adaptPlayerPanelResponse(adaptHoldemReplayResponse(fs.readFileSync(file, "utf8"))),
            ),
          );
          modified = current;
        }
        res.set("Cache-Control", "no-store").type("js").send(adapted);
      });
    }

  for (const bundle of ["Zjh", "Qznn", "Bairen", "BairenMultyBet"]) {
    const bundleDir = path.join(clientDir, "assets", bundle);
    if (fs.existsSync(bundleDir))
      for (const name of fs
        .readdirSync(bundleDir)
        .filter((file) => /^index\.[^.]+\.js$/.test(file))) {
        const file = path.join(bundleDir, name);
        let modified = -1,
          adapted: string | undefined;
        app.get(
          ["/" + version + "/assets/" + bundle + "/" + name, "/assets/" + bundle + "/" + name],
          (_req, res) => {
            const current = fs.statSync(file).mtimeMs;
            if (current !== modified) {
              adapted = adaptHundredCleanupResponse(
                adaptRoomUiResponse(fs.readFileSync(file, "utf8")),
              );
              modified = current;
            }
            res.set("Cache-Control", "no-store").type("js").send(adapted);
          },
        );
      }
  }

  const multiDir = path.join(clientDir, "assets/MultyBet");
  if (fs.existsSync(multiDir))
    for (const name of fs.readdirSync(multiDir).filter((file) => /^index\.[^.]+\.js$/.test(file))) {
      const file = path.join(multiDir, name);
      let modified = -1,
        adapted: string | undefined;
      app.get([`/${version}/assets/MultyBet/${name}`, `/assets/MultyBet/${name}`], (_req, res) => {
        const current = fs.statSync(file).mtimeMs;
        if (current !== modified) {
          adapted = adaptHundredCleanupResponse(
            adaptScratchMultiResponse(fs.readFileSync(file, "utf8")),
          );
          modified = current;
        }
        res.set("Cache-Control", "no-store").type("js").send(adapted);
      });
    }

  for (const name of LANG_MODULES) {
    const files = langModuleFiles(clientDir, name);
    if (!files) {
      continue;
    }
    if (files.config) {
      const configPath = path.join(files.dir, files.config);
      app.get(`/${version}/assets/${name}/config.json`, (_req, res) => {
        res.set("Cache-Control", "no-store").sendFile(configPath);
      });
    }
    if (files.index) {
      const indexPath = path.join(files.dir, files.index);
      app.get(`/${version}/assets/${name}/index.ts`, (_req, res) => {
        res.set("Cache-Control", "no-store").type("application/javascript").sendFile(indexPath);
      });
    }
    app.use(`/${version}/assets/${name}`, express.static(files.dir));
  }

  app.use(`/${version}`, express.static(clientDir));
  app.use(express.static(clientDir));
  return app;
}
