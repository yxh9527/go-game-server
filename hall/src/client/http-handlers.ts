import { adaptClientStartup, startupScript } from "./startup-response";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { env } from "../../../shared/rpc/env";
import {
  browserEndpoints,
  clientEndpointScript,
  staticRoot as defaultStaticRoot,
} from "../../../shared/client-version";
import { mountHallAssets } from "../../../shared/hall-assets";
import type { ServiceConfig } from "../../../shared/types";
import { adaptScratchMultiResponse } from "./scratch-multi-response";
import { adaptHoldemReplayResponse } from "./holdem-replay-response";
import { adaptPlayerPanelResponse } from "./player-panel-response";
import { adaptRoomUiResponse } from "./room-ui-response";
import { adaptHundredCleanupResponse } from "./hundred-cleanup-response";
import { adaptSeatStartPrompt } from "./seat-start-prompt";
import type { Response } from "express";
import type { ClientLanguageModule } from "./types";

// The browser development patch does not exist in the production bundle.
const CLIENT_DEV_PATCH = env.isDev
  ? (await import("../../../cache/client-web/dev-patch")).CLIENT_DEV_PATCH
  : "";

// 开发壳只存在于 cache/，生产构建不包含它。
const devSlots = env.isDev ? await import("../../../cache/client-web/slots") : null;

const LANG_MODULES = ["common", "login", "server", "web", "payment"];
const FINGERPRINTED_ASSET = /(?:^|[._-])[a-f0-9]{5,}(?:[._-]|$)/i;

function setClientAssetCacheHeaders(res: Response, filePath: string) {
  if (FINGERPRINTED_ASSET.test(path.basename(filePath))) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  }
}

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

function serveIndex(clientDir: string, res: Response, config: ServiceConfig) {
  const file = path.join(clientDir, "index.html");
  let html = fs.readFileSync(file, "utf8");
  html = html.replace("<head>", `<head>${CLIENT_DEV_PATCH}${clientEndpointScript(config)}`);
  res.set("Cache-Control", "no-store").type("html").send(html);
}

export function createHttpHandlers(
  version: string,
  clientDir: string,
  staticRoot = defaultStaticRoot,
  config = env.config,
) {
  const app = express.Router();

  app.use("/avator", express.static(path.join(staticRoot, "avator")));
  const endpoints = browserEndpoints(config);
  devSlots?.mountDevSlots(app, staticRoot, endpoints.slots_api_url);
  mountHallAssets(app, staticRoot, endpoints.client_url, env.isDev, endpoints.slots_api_url);
  app.get(
    ["/", "/index.html", `/${version}`, `/${version}/`, `/${version}/index.html`],
    (_req, res) => {
      serveIndex(clientDir, res, config);
    },
  );
  app.get(`/${version}/js/webHallEarly.js`, (_req, res) => {
    const source = fs.readFileSync(path.join(clientDir, "js/webHallEarly.js"), "utf8");
    // Tell the hall as soon as the pre-Cocos bridge can receive the queued room entry.
    const earlyBridge = `
if (window.__webHallEarly) {
  var bridge = window.__webHallEarly;
  if (!bridge.__gogameReadyAck) {
    var take = bridge.take;
    bridge.take = function () {
      var cached = take.apply(this, arguments);
      if (cached) window.parent.postMessage({ type: "webHallClientReady" }, "*");
      return cached;
    };
    bridge.__gogameReadyAck = true;
  }
  window.parent.postMessage({ type: "webHallReady" }, "*");
}`;
    res
      .set("Cache-Control", "no-store")
      .type("application/javascript")
      .send(`${source}\n${earlyBridge}\n`);
  });

  const entry = path.join(clientDir, "js/index.js");
  if (fs.existsSync(entry)) {
    app.get(["/" + version + "/js/index.js", "/js/index.js"], startupScript(entry, adaptClientStartup));
  }
  const engineFiles = fs.existsSync(clientDir) ? fs.readdirSync(clientDir) : [];
  for (const engine of engineFiles) {
    if (!/^cocos2d-js-min\.[a-f0-9]+\.js$/i.test(engine)) continue;
    app.get(
      ["/" + version + "/" + engine, "/" + engine],
      startupScript(path.join(clientDir, engine), (source) => source, "public, max-age=31536000, immutable"),
    );
  }

  const mainDir = path.join(clientDir, "assets/main");
  if (fs.existsSync(mainDir))
    for (const name of fs.readdirSync(mainDir).filter((file) => /^index\.[^.]+\.js$/.test(file))) {
      const file = path.join(mainDir, name);
      app.get(["/" + version + "/assets/main/" + name, "/assets/main/" + name],
        startupScript(file, (source) => adaptHundredCleanupResponse(
          adaptRoomUiResponse(adaptPlayerPanelResponse(adaptHoldemReplayResponse(source))),
        )));
    }

  for (const bundle of [
    "Holdem",
    "Zjh",
    "Qznn",
    "Sgay",
    "KszQznn",
    "Dzjh",
    "Dznn",
    "Bjk",
    "Sss",
    "Csmj",
    "Jsmj",
    "Guandan",
    "Bairen",
    "BairenMultyBet",
  ]) {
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
                adaptRoomUiResponse(adaptHoldemReplayResponse(fs.readFileSync(file, "utf8"))),
              );
              adapted = adaptSeatStartPrompt(adapted);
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

  app.use(`/${version}`, express.static(clientDir, { setHeaders: setClientAssetCacheHeaders }));
  app.use(express.static(clientDir, { setHeaders: setClientAssetCacheHeaders }));
  if (version === "2.0.1279") {
    // Cocos can preload this shared texture under the Holdem bundle without
    // its hash. Dzjh and Dznn both declare the identical original texture.
    const alias = "/assets/Holdem/native/19/191afff0f.png";
    const original = path.join(clientDir, "assets/Dzjh/native/19/191afff0f.37075.png");
    app.get([`/${version}${alias}`, alias], (_req, res) => res.sendFile(original));
  }
  return app;
}
