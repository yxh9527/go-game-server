import type { ServiceConfig, RoomRouteRequest } from "../../shared/types";
import type { IRouter, NextFunction } from "express";
import type { HallWebRuntime, HallWebHostRequest, HallWebRequest, HallWebResponse } from "./types";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  clientVersion,
  browserEndpoints,
  browserSocketDomain,
  staticRoot,
} from "../../shared/client-version";
import {
  gameServerForRoom,
  normalizeGameServers,
  publicGameServerDomain as instanceDomain,
  selectGameServer,
} from "../../shared/game-server-routing";
import { env } from "../../shared/rpc/env";
import { adaptClientOrigin, hallTemplatePath, mountHallAssets } from "../../shared/hall-assets";
import { proxyToClientWeb } from "./static-proxy";

export { adaptClientOrigin, clientVersion };
export function publicGameServerDomain(
  node: Parameters<typeof instanceDomain>[0],
  hundred = false,
): string {
  return instanceDomain(node, hundred);
}
// 开发补丁不随生产包分发，不能从业务模块静态引入。
export const HALL_DEV_PATCH = env.isDev
  ? (await import("../../cache/hall/dev-patch")).HALL_DEV_PATCH
  : "";

export function publicWsHost(
  req: HallWebHostRequest | null | undefined,
  config: ServiceConfig,
  env: string | undefined,
): string {
  const endpoint = browserEndpoints(config).game_ws_url;
  if (endpoint) return browserSocketDomain(endpoint);
  if (env === "dev" && req) {
    const host = String(req.headers.host || "lobby.localhost:11042");
    const [name, port] = host.split(":");
    if (name === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(name)) {
      return `www.localhost${port ? `:${port}` : ""}`;
    }
    const labels = name.split(".");
    labels[0] = "www";
    return `${labels.join(".")}${port ? `:${port}` : ""}`;
  }
  return config.game_server || "";
}

export function publicHundredWsHost(
  req: HallWebHostRequest | null | undefined,
  config: ServiceConfig,
  env: string | undefined,
): string {
  const endpoint = browserEndpoints(config).hundred_ws_url;
  if (endpoint) return browserSocketDomain(endpoint);
  if (env === "dev" && req) {
    // Native SocketMgr suppresses RoomSocket2 when both public hosts match.
    // The existing dev WS proxy accepts both names on the same listener.
    const domain = publicWsHost(req, config, env);
    return domain.replace(/^www\./, "hundred.");
  }
  return config.hundred_server || config.game_server || "";
}

export function publicGameServerForRoom(config: ServiceConfig, room: RoomRouteRequest): string {
  return publicGameServerDomain(gameServerForRoom(config, room));
}

export function publicGameServerForMatch(
  config: ServiceConfig,
  agentId: unknown,
  matchId: unknown,
  instanceId = "",
): string {
  return publicGameServerDomain(gameServerNodeForMatch(config, agentId, matchId, instanceId));
}

export function gameServerNodeForMatch(
  config: ServiceConfig,
  agentId: unknown,
  matchId: unknown,
  instanceId = "",
) {
  const nodes = normalizeGameServers(config);
  const owner = instanceId
    ? nodes.find((node) => node.id === instanceId)
    : selectGameServer(
        { game_servers: nodes },
        `tournament:${Number(agentId) || 0}:${Number(matchId)}`,
      );
  if (!owner)
    throw Object.assign(new Error("Tournament owner instance is not configured"), { status: 503 });
  return owner;
}

function hallTemplate(): string {
  return fs.readFileSync(path.join(staticRoot, "hall/21/0/index.html"), "utf8");
}

function directHallTemplate(template: string, gameType: string, subGameType: string): string {
  // The export contains SSR markup for 21/0. Direct entries render their own initial page.
  const root = /<div id="__next">[\s\S]*?<\/div>(?=<script id="__NEXT_DATA__")/;
  const nextData = /(<script id="__NEXT_DATA__"[^>]*>)([^<]+)(<\/script>)/;
  if (!root.test(template) || !nextData.test(template))
    throw new Error("Hall template changed; verify rendering for direct entries");
  return template
    .replace(root, '<div id="__next"></div>')
    .replace(nextData, (_match, start: string, contents: string, end: string) => {
      const data = JSON.parse(contents) as {
        props: { pageProps: Record<string, unknown> };
        query: Record<string, unknown>;
      };
      data.query = { ...data.query, gameType, subGameType };
      data.props.pageProps = {
        ...data.props.pageProps,
        initialGameType: Number(gameType),
        initialSubGameType: Number(subGameType),
        // For electronic entries the second segment selects a list (all/hot/new/played), not a room.
        ...(Number(gameType) === 2000 ? {} : { launchRoomType: Number(subGameType) }),
      };
      return start + JSON.stringify(data).replaceAll("<", "\\u003c") + end;
    });
}

function fishHallTemplate(template: string): string {
  const root = /<div id="__next">[\s\S]*?<\/div>(?=<script id="__NEXT_DATA__")/;
  const nextData = /(<script id="__NEXT_DATA__"[^>]*>)([^<]+)(<\/script>)/;
  if (!root.test(template) || !nextData.test(template))
    throw new Error("Hall template changed; verify fish page rendering");
  const chunks = path.join(staticRoot, "hall/_next/static/chunks/pages");
  const fishBundle = fs.readdirSync(chunks).find((name) => /^fish-[a-f0-9]+\.js$/.test(name));
  const fishStyles = fs
    .readdirSync(path.join(staticRoot, "hall/_next/static/css"))
    .filter((name) => name.endsWith(".css"))
    .filter((name) =>
      fs
        .readFileSync(path.join(staticRoot, "hall/_next/static/css", name), "utf8")
        .includes("fish_layer__"),
    );
  if (!fishBundle || fishStyles.length !== 1)
    throw new Error("Fish page bundle or stylesheet is missing or ambiguous");
  let html = template.replace(root, '<div id="__next"></div>');
  html = html.replace(
    /<script[^>]+src="\/_next\/static\/chunks\/pages\/%5BgameType%5D\/%5BsubGameType%5D-[a-f0-9]+\.js"[^>]*><\/script>/,
    `<script src="/_next/static/chunks/pages/${fishBundle}"></script>`,
  );
  if (html === template || !html.includes(`pages/${fishBundle}`))
    throw new Error("Hall template changed; fish page script tag was not replaced");
  html = html.replace(
    "</head>",
    `<link rel="stylesheet" href="/_next/static/css/${fishStyles[0]}"></head>`,
  );
  return html.replace(nextData, (_match, start: string, contents: string, end: string) => {
    const data = JSON.parse(contents) as {
      page: string;
      query: Record<string, unknown>;
      gsp?: boolean;
      props: { pageProps: Record<string, unknown>; [key: string]: unknown };
    };
    data.page = "/fish";
    data.query = {};
    delete data.gsp;
    data.props.pageProps = {};
    delete data.props.__N_SSG;
    delete data.props.__N_SSP;
    return start + JSON.stringify(data).replaceAll("<", "\\u003c") + end;
  });
}

function isHallPath(gameType: unknown, subGameType: unknown): boolean {
  return (
    /^\d{1,10}$/.test(String(gameType || "")) && /^-?\d{1,10}$/.test(String(subGameType || ""))
  );
}

export function withLoginQuery(url: string, version: string): string {
  const u = new URL(url, "http://lobby.localhost");
  // open-api owns the issued credential. Native clients read userToken;
  // overwrite a stale/dev alias rather than let the two fields disagree.
  const issuedToken = u.searchParams.get("token");
  if (issuedToken) u.searchParams.set("userToken", issuedToken);
  if (!u.searchParams.get("userToken")) {
    u.searchParams.set("userId", u.searchParams.get("userId") || "10001");
    u.searchParams.set("userToken", "dev");
  }
  if (!u.searchParams.get("userId")) {
    u.searchParams.set("userId", "10001");
  }
  // Captured Cocos GameUtils.isApi() requires apiData.openId. Without it the
  // iframe stays on launch and never consumes openGame.
  if (!u.searchParams.get("openId")) {
    u.searchParams.set("openId", u.searchParams.get("userId") || "10001");
  }
  if (!u.searchParams.get("isOb")) {
    u.searchParams.set("isOb", "false");
  }
  if (!u.searchParams.get("v")) {
    u.searchParams.set("v", version);
  }
  return `${u.pathname}${u.search}`;
}

export function mountWeb(app: IRouter, runtime: HallWebRuntime): void | Promise<void> {
  const upstream = runtime.config.client_web;
  if (!upstream) return mountHall(app, runtime, hallTemplate(), clientVersion());
  return fetch(new URL(hallTemplatePath, "http://" + upstream), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  }).then(async (response) => {
    const version = response.headers.get("X-Gogame-Client-Version");
    if (!response.ok || !version || !/^\d+\.\d[\d.]*$/.test(version)) {
      await response.body?.cancel();
      throw new Error("client-web failed to serve the hall template: HTTP " + response.status);
    }
    mountHall(app, runtime, await response.text(), version);
  });
}

function mountHall(app: IRouter, runtime: HallWebRuntime, template: string, version: string) {
  const endpoints = browserEndpoints(runtime.config);
  const port = runtime.config.server_port || 11042;
  const hallEntry = `/21/0`;

  function renderHall(res: HallWebResponse, html: string): void {
    if (html.indexOf("GOGAME-HALL") < 0) {
      html = html.replace("<head>", `<head>${HALL_DEV_PATCH}`);
    }
    res.set("Cache-Control", "no-store").type("html").send(html);
  }

  app.use((req: HallWebRequest, res: HallWebResponse, next: NextFunction) => {
    const hostname = String(req.headers.host || "").split(":")[0];
    if (!endpoints.hall_url && (hostname === "localhost" || hostname === "127.0.0.1")) {
      const dest = withLoginQuery(req.originalUrl === "/" ? hallEntry : req.originalUrl, version);
      res.redirect(302, `http://lobby.localhost:${port}${dest}`);
      return;
    }
    next();
  });

  app.get("/", (_req: HallWebRequest, res: HallWebResponse) => {
    res.redirect(
      302,
      (endpoints.hall_url || "") +
        withLoginQuery(
          hallEntry + (_req.url.includes("?") ? _req.url.slice(_req.url.indexOf("?")) : ""),
          version,
        ),
    );
  });

  app.get(
    ["/game", "/:ver/game"],
    (req: HallWebRequest, res: HallWebResponse, next: NextFunction) => {
      if (req.params.ver && !/^\d+\.\d[\d.]*$/.test(req.params.ver) && req.params.ver !== "game") {
        next();
        return;
      }
      const q = new URLSearchParams(req.query as Record<string, string>).toString();
      res.redirect(302, withLoginQuery(`${hallEntry}${q ? `?${q}` : ""}`, version));
    },
  );

  app.get("/fish", (req: HallWebRequest, res: HallWebResponse) => {
    if (
      !req.query.userToken ||
      !req.query.v ||
      !req.query.openId ||
      (req.query.token && req.query.userToken !== req.query.token)
    ) {
      res.redirect(302, withLoginQuery(req.originalUrl, version));
      return;
    }
    renderHall(res, fishHallTemplate(template));
  });

  app.get("/_next/data/:buildId/game.json", (_req: HallWebRequest, res: HallWebResponse) => {
    res.json({ pageProps: {}, __N_SSG: true });
  });

  app.get(
    "/:version/:gameType/:subGameType",
    (req: HallWebRequest, res: HallWebResponse, next: NextFunction) => {
      if (
        !/^\d+\.\d[\d.]*$/.test(req.params.version) ||
        !isHallPath(req.params.gameType, req.params.subGameType)
      ) {
        next();
        return;
      }
      const q = new URLSearchParams(req.query as Record<string, string>);
      q.set("v", q.get("v") || req.params.version);
      res.redirect(
        302,
        withLoginQuery(
          `/${req.params.gameType}/${req.params.subGameType}?${q.toString()}`,
          version,
        ),
      );
    },
  );

  app.get(
    "/:gameType/:subGameType",
    (req: HallWebRequest, res: HallWebResponse, next: NextFunction) => {
      if (!isHallPath(req.params.gameType, req.params.subGameType)) {
        next();
        return;
      }
      if (
        !req.query.userToken ||
        !req.query.v ||
        !req.query.openId ||
        (req.query.token && req.query.userToken !== req.query.token)
      ) {
        res.redirect(302, withLoginQuery(req.originalUrl, version));
        return;
      }
      const { gameType, subGameType } = req.params;
      renderHall(
        res,
        gameType === "21" && subGameType === "0"
          ? template
          : directHallTemplate(template, gameType, subGameType),
      );
    },
  );

  const upstream = runtime.config.client_web;
  if (upstream) {
    const localGameAssets = env.isDev
      ? /^\/(?:_next|l01|avator|elec|common|shared|\d+)(?:\/|$)/
      : /^\/(?:_next|l01|avator|elec)(?:\/|$)/;
    app.get(localGameAssets, (req, res) => {
      proxyToClientWeb(req, res, upstream, undefined, { assetOnly: true });
    });
  } else {
    mountHallAssets(app, staticRoot, endpoints.client_url, env.isDev);
    app.use("/avator", express.static(path.join(staticRoot, "avator")));
  }
}
