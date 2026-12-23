import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import express, { type Express, type Request, type Response } from "express";
import { openSession } from "./session";

const assets = resolve(import.meta.dirname, "../../static/client/slots");
const icon = "/48/4bb4a4526f.0f160.png";
const guestOptions = {
  grtp: 0,
  bf: 0,
  et: 0,
  np: 0,
  as: 1000,
  asc: 1,
  std: 0,
  hnp: 0,
  ts: 1,
  smpo: 0,
  swf: 0,
  sp: 0,
  rcf: 0,
  sbb: 0,
  hwl: 0,
  ab: 0,
};
// 原版 GameRule/Get 的展示参数，不是本地估算卷轴的实测回报率。
const referenceRtp = 96.75;
const gameRule = {
  rtp: { Default: { min: referenceRtp, max: referenceRtp } },
  grtpi: [
    { gt: "Default", grtps: ["min", "max"].map((t) => ({ t, tphr: null, rtp: referenceRtp })) },
  ],
  ows: { itare: false, tart: 0, igare: false, gart: 0 },
  jws: null,
};
const auth = "/web-api/auth/session/v2";
const form = express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 24 });

export interface ShellGame {
  id: number;
  slug: string;
  nameZh: string;
  nameEn: string;
  icon: string;
}

function invalidSession(res: Response): void {
  res.json({
    dt: null,
    err: { cd: "1302", msg: "Invalid local session", tid: res.locals.requestId },
  });
}

// 壳将主机首段替换成 api。这个地址不是有效 URL，必须在浏览器解析之前改写。
const localApi = String.raw`<script>
(() => {
  const { hostname, host, origin } = location;
  if (hostname !== '127.0.0.1') return;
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

function gameEntry(game: ShellGame) {
  const read = (file: string) => readFileSync(join(assets, file), "utf8");
  return read(`${game.id}/index.html`)
    .replace("<head>", () => "<head>" + localApi)
    .replace("</head>", () => read("common/go_loader_head.html") + "</head>")
    .replace('<script id="main-script"', (tag) => read("common/go_loader_body.html") + tag)
    .replace("</body>", () => recoveryWatchdog + '<script src="/common/go_brand_patch.js"></script></body>');
}

export function mountShell(
  app: Express,
  games: ShellGame[],
  balance: (gameId: number, atk: string) => Promise<number>,
): void {
  const byId = new Map(games.map((game) => [game.id, game]));
  /** 按请求体 gi 找游戏，校验本地会话并返回带签名的登录响应。 */
  function verify(req: Request, res: Response): void {
    res.set("Cache-Control", "no-store");
    const body = req.body;
    const game = byId.get(Number(body.gi));
    if (
      !game ||
      String(game.id) !== String(body.gi) ||
      body.btt !== "2" ||
      body.pf !== "2" ||
      typeof body.otk !== "string" ||
      !body.otk
    )
      return invalidSession(res);
    // 新开试玩时原版客户端发送字面量 tk=null；续登必须匹配当前试玩会话。
    const resume = req.path.endsWith("/verifySession") && body.tk !== "null";
    if (resume && !body.tk) return invalidSession(res);
    const session = openSession(req, res, game.id, resume ? body.tk : undefined);
    if (!session) return invalidSession(res);
    const { atk } = session;
    // 客户端校验 ioph = HMAC-SHA256(固定密钥, host + 游戏 ID + otk + token) 的前 12 位。
    const ioph = createHmac("sha256", "ER3N4z2BqFg9VCYg")
      .update(`${req.headers.host}${body.gi}${body.otk}${atk}`)
      .digest("hex")
      .slice(0, 12);
    res.json({
      dt: {
        oj: { jid: 1 },
        // 试玩身份为匿名访客；余额和注单由会话隔离，不以 pid 区分。
        pid: "0",
        pcd: "",
        tk: atk,
        st: 1,
        cc: "",
        cs: "",
        geu: `game-api/${game.slug}/`,
        lau: "/game-api/lobby/",
        bau: "web-api/game-proxy/",
        gm: [{ gid: game.id, st: 1, msdt: 1552963318000, medt: 1552963318000, amsg: "" }],
        gcv: "5.5.0.3",
        jc: guestOptions,
        uiogc: {
          ...guestOptions,
          bb: 1,
          gec: 1,
          cbu: 0,
          cl: 0,
          mr: 0,
          phtr: 0,
          vc: 0,
          il: 0,
          rp: 0,
          gc: 0,
          ign: 0,
          tsn: 0,
          we: 0,
          gsc: 1,
          bu: 0,
          pwr: 0,
          hd: 0,
          igv: 0,
          grt: 0,
          ivs: 0,
          ir: 0,
          gvs: 0,
          hn: 1,
          fbrc: 1,
        },
        ec: [],
        occ: { rurl: "", tcm: "", tsc: 0, ttp: 0, tlb: "", trb: "" },
        ioph,
      },
      err: null,
    });
  }

  app.get("/", (req, res) => {
    const params = new URLSearchParams(req.originalUrl.split("?")[1] ?? "");
    if (!params.has("ot")) params.set("ot", "local");
    if (!params.has("l")) params.set("l", "zh");
    if (!params.has("btt")) params.set("btt", "2");
    res.redirect(`/${games[0].id}/index.html?${params}`);
  });
  for (const game of games) {
    const entry = `/${game.id}/index.html`;
    app.get([`/${game.id}`, entry], (req, res) => {
      res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      const incoming = new URLSearchParams(req.originalUrl.split("?")[1] ?? "");
      const params = new URLSearchParams(incoming);
      if (!params.has("ot")) params.set("ot", "local");
      if (!params.has("l")) params.set("l", "zh");
      if (!params.has("btt")) params.set("btt", "2");
      if (req.path !== entry || params.toString() !== incoming.toString()) {
        return res.redirect(`${entry}?${params}`);
      }
      res.type("html").send(gameEntry(game));
    });
  }
  app.get("/favicon/favicon-:size.png", (_req, res) => res.sendFile(join(assets, icon)));
  app.use(express.static(assets, { index: false, redirect: false }));

  app.post([`${auth}/verifySession`, `${auth}/verifyOperatorPlayerSession`], form, verify);
  /** 按 gid/gi 复用游戏代理元数据路由，响应内容由对应游戏决定。 */
  function metadata(
    path: string,
    data: (game: ShellGame, req: Request, balance: number) => unknown,
  ): void {
    app.post(`/web-api/game-proxy/${path}`, form, async (req, res, next) => {
      res.set("Cache-Control", "no-store");
      const gid = req.body.gid ?? req.body.gi;
      const game = byId.get(Number(gid));
      if (
        !game ||
        String(game.id) !== String(gid) ||
        req.body.btt !== "2" ||
        req.body.pf !== "2" ||
        typeof req.body.atk !== "string" ||
        !req.body.atk
      )
        return invalidSession(res);
      const session = openSession(req, res, game.id, req.body.atk);
      if (!session) return invalidSession(res);
      try {
        const amount =
          path === "v2/GameWallet/Get" ? await balance(game.id, session.atk) : session.balance;
        res.json({ dt: data(game, req, amount), err: null });
      } catch (error) {
        next(error);
      }
    });
  }
  metadata("ServerManager/RefreshWallet", () => true);
  metadata("v2/GameRule/Get", () => gameRule);
  metadata("v2/GameName/Get", (game, req) => ({
    [game.id]: req.body.lang === "zh" ? game.nameZh : game.nameEn,
  }));
  metadata("v2/Resources/GetByResourcesTypeIds", (game, req) =>
    req.body.rtids === "7"
      ? [{ rid: game.id, rtid: 7, url: game.icon, l: "en-US", ut: "2019-08-21T03:56:50" }]
      : [],
  );
  metadata("v2/GameWallet/Get", (_game, _req, balance) => ({
    bwc: 0,
    fgwc: 0,
    cc: "PGC",
    tb: balance,
    pb: 0,
    cb: balance,
    tbb: 0,
    tfgb: 0,
    rfgc: 0,
    inbe: false,
    infge: false,
    iebe: false,
    iefge: false,
    ch: { k: "0_C", cid: 0, cb: balance },
    p: null,
    ocr: null,
  }));
}
