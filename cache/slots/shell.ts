import { createHmac } from "node:crypto";
import express, { type Express, type Request, type Response } from "express";
import { openSession } from "./session";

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

/** 开发进程只处理试玩会话和游戏元数据；页面及静态资源由 Web 提供。 */
export function mountShell(
  app: Express,
  games: ShellGame[],
  balance: (gameId: number, atk: string) => Promise<number>,
  { beginProtocol, webResponse }: {
    beginProtocol(res: Response, path: string, request: object): void;
    webResponse(res: Response, response: unknown): void;
  },
): void {
  const byId = new Map(games.map((game) => [game.id, game]));
  /** 保留原版业务错误码和请求号，不记录无效凭据。 */
  function invalidSession(res: Response): void {
    const response = { dt: null, err: { cd: "1302", msg: "Invalid local session", tid: res.locals.requestId } };
    webResponse(res, response);
    res.json(response);
  }
  /** 按请求体 gi 找游戏，校验本地会话并返回带签名的登录响应。 */
  function verify(req: Request, res: Response): void {
    res.set("Cache-Control", "no-store");
    const body = req.body;
    const game = byId.get(Number(body.gi));
    res.locals.gameId = game?.id;
    beginProtocol(res, req.path, body);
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
    const response = {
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
    };
    const { st, cc, cs, geu, lau, bau, gm, gcv, jc, uiogc, ec } = response.dt;
    webResponse(res, { dt: { st, cc, cs, geu, lau, bau, gm, gcv, jc, uiogc, ec }, err: null });
    res.json(response);
  }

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
      res.locals.gameId = game?.id;
      beginProtocol(res, req.path, req.body);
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
        const response = { dt: data(game, req, amount), err: null };
        webResponse(res, response);
        res.json(response);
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
