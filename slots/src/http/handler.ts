import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import type { ServiceLogger } from "../../../shared/logger";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../core/pgEncryption";
import { SpinError } from "../core/baseLogic";
import { SlotRpcError, type SlotQuery } from "../rpc/types";
import type { RoundRuntime } from "../session/rounds";
import { createGameEntries, SHELL_GAMES, type GameEntry, type InfoEnvelope, type SpinEnvelope } from "./games";

export interface SlotsRuntime {
  log: ServiceLogger;
  dev: boolean;
  services?: RoundRuntime;
}

// 请求只取业务参数。整个消息先转为单行 JSON，防止控制台截断深层盘面和大整数精度损失。
function protocolLine(message: unknown) {
  return JSON.stringify(message, (key, value) => {
    if (/^(atk|otk?|tk|token|userToken|authorization|cookie|password|ioph)$/i.test(key)) return undefined;
    return typeof value === "bigint" ? value.toString() : value;
  });
}

/** 每个版本只绑定处理器和无状态规则，运行依赖由常驻进程传入。 */
export async function createHttpHandlers({ log, dev, services }: SlotsRuntime) {
  const games = services ? createGameEntries(services) : [];
  const app = Object.assign(express(), {
    async sweep() {
      await Promise.all(games.map((game) => game.sweep()));
    },
  });
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    if (req.method !== "POST") return next();
    const start = performance.now();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.set("X-Slots-Request-Id", requestId);
    const path = req.path;
    log.debug("slots request", {
      requestId,
      releaseId: res.locals.releaseId,
      gameId: res.locals.gameId,
      path,
      bytes: req.headers["content-length"],
    });
    res.once("close", () => {
      if (!res.writableFinished) log.warn("slots response interrupted", { requestId, path, gameId: res.locals.gameId });
    });
    res.on("finish", () =>
      log.debug("slots response", {
        requestId,
        releaseId: res.locals.releaseId,
        gameId: res.locals.gameId,
        path,
        status: res.statusCode,
        bytes: res.getHeader("content-length"),
        elapsedMs: Math.round(performance.now() - start),
      }),
    );
    next();
  });
  if (!services) {
    app.use((_req, res) => {
      res.status(503).json({ dt: null, err: { cd: "WALLET_UNAVAILABLE" } });
    });
    return app;
  }

  app.get("/health", (_req, res) => {
    res.json({ code: 0, data: { service: "slots", env: dev ? "dev" : "prod" } });
  });

  const { rpc } = services;
  const bySlug = new Map(games.map((game) => [game.slug, game]));
  const byId = new Map(games.map((game) => [game.id, game]));
  const raw = express.raw({ type: "application/octet-stream", limit: 512, inflate: false });

  // 在请求进入钱包或等待锁之前记录，响应或拒绝用相同 requestId 关联。
  function beginProtocol(res: express.Response, path: string, request: object) {
    const fields: Record<string, string | number> = {};
    const keys = path.startsWith("/web-api/")
      ? ["gid", "gi", "pf", "btt", "wk", "bn", "rc", "dtf", "dtt", "lang", "l", "rtids"]
      : ["id", "cs", "ml", "pf", "btt", "wk", "bn", "ps", "pft", "uft"];
    for (const key of keys) {
      const value = Reflect.get(request, key);
      if (typeof value === "string" || typeof value === "number") fields[key] = value;
    }
    const { requestId, releaseId, gameId } = res.locals;
    const message = { requestId, releaseId, gameId, path, request: fields };
    res.locals.protocol = message;
    log.info("slots protocol request", protocolLine(message));
  }

  /** Web 协议只记录业务回包。登录由本地壳单独挑出公开配置，不将认证对象交给日志。 */
  function webResponse(res: express.Response, response: unknown) {
    log.info("slots web", protocolLine({ ...res.locals.protocol, status: res.statusCode, response }));
  }

  /** 专用选择端点只注册到所属游戏；与普通 Spin 共用协议、鉴权和响应编码。 */
  const transaction = (spin: boolean, choiceGame?: GameEntry): RequestHandler => async (req, res, next) => {
    try {
      const game = choiceGame ?? bySlug.get(String(req.params.slug));
      if (!game || game.legacy) throw new SpinError("UNKNOWN_GAME");
      res.locals.gameId = game.id;
      if (!Buffer.isBuffer(req.body) || req.body.length < 2) throw new SpinError("INVALID_BODY");
      const pos = wirePosRaw(game.id);
      let request: SpinEnvelope | InfoEnvelope;
      let marker: number;
      try {
        const decoded = decodeSlotWire(req.body, pos);
        marker = decoded.marker;
        request = spin ? game.decodeSpin(decoded.plain) : game.decodeInfo(decoded.plain);
      } catch {
        throw new SpinError("INVALID_WIRE");
      }
      if (
        request.btt !== 2 ||
        request.pf !== 2 ||
        typeof request.atk !== "string" ||
        request.atk.length > 64 ||
        (request.wk && request.wk !== "0_C")
      )
        throw new SpinError("INVALID_REQUEST");
      if (spin) {
        const spinRequest = request as SpinEnvelope;
        if (!/^\d{1,20}$/.test(spinRequest.id) || spinRequest.wk !== "0_C")
          throw new SpinError("INVALID_REQUEST");
      }
      beginProtocol(res, req.path, request);
      const user = await rpc.getUser(request.atk, game.id);
      const result = choiceGame
        ? await choiceGame.choose!(user, request as SpinEnvelope)
        : spin ? await game.spin(user, request as SpinEnvelope) : await game.info(user);
      if (spin) {
        log.info("slots spin", {
          requestId: res.locals.requestId,
          releaseId: res.locals.releaseId,
          gameId: game.id,
          sid: result.sid,
          psid: result.psid,
          debit: result.tb,
          payout: result.tw,
        });
      }
      // 原版客户端按本次请求的 marker 解响应；同一注单重发时也必须按新请求重编。
      const plain = game.encode(result);
      log.info("slots proto", protocolLine({ ...res.locals.protocol, response: game.decodeResponse!(plain) }));
      const wire = encodeSlotWire(plain, marker, pos);
      res
        .type("application/octet-stream")
        .send(Buffer.from(wire.buffer, wire.byteOffset, wire.byteLength));
    } catch (error) {
      next(error);
    }
  };
  app.post("/game-api/:slug/v4/GameInfo/Get", raw, transaction(false));
  app.post("/game-api/:slug/v4/Spin", raw, transaction(true));
  for (const game of games) {
    if (game.choicePath) app.post(`/game-api/${game.slug}/${game.choicePath}`, raw, transaction(true, game));
  }

  // 24、60 走 v2 表单和 JSON 响应。
  const legacyForm = express.urlencoded({ extended: false, limit: "8kb" });
  const legacyTransaction: RequestHandler = async (req, res, next) => {
    try {
      const game = bySlug.get(String(req.params.slug));
      if (!game || !game.legacy) throw new SpinError("UNKNOWN_GAME");
      res.locals.gameId = game.id;
      const spin = req.path.toLowerCase().endsWith("/spin");
      const form = {
        ...(req.query as Record<string, unknown>),
        ...((req.body ?? {}) as Record<string, unknown>),
      };
      const request = spin ? game.legacy.decodeSpin(form) : game.legacy.decodeInfo(form);
      if (
        typeof request.atk !== "string" ||
        !request.atk ||
        request.atk.length > 64 ||
        request.pf !== 2 ||
        request.btt !== 2 ||
        request.wk !== "0_C" ||
        (spin && !/^\d{1,20}$/.test((request as SpinEnvelope).id))
      )
        throw new SpinError("INVALID_REQUEST");
      beginProtocol(res, req.path, request);
      const user = await rpc.getUser(request.atk, game.id);
      const result = spin ? await game.spin(user, request as SpinEnvelope) : await game.info(user);
      if (spin) {
        log.info("slots spin", {
          requestId: res.locals.requestId,
          releaseId: res.locals.releaseId,
          gameId: game.id,
          sid: result.sid,
          psid: result.psid,
          debit: result.tb,
          payout: result.tw,
        });
      }
      const dt = spin ? { si: result } : game.legacy.encodeInfo(result);
      const response = { dt, err: null };
      log.info("slots json", protocolLine({ ...res.locals.protocol, response }));
      res.json(response);
    } catch (error) {
      next(error);
    }
  };
  app.post("/game-api/:slug/v2/Spin", legacyForm, legacyTransaction);
  app.post("/game-api/:slug/v2/GameInfo", legacyForm, legacyTransaction);
  app.post("/game-api/:slug/v2/GameInfo/Get", legacyForm, legacyTransaction);

  app.post(
    ["/web-api/game-proxy/v2/BetHistory/Get", "/web-api/game-proxy/v2/BetSummary/Get"],
    express.urlencoded({ extended: false, limit: 4096 }),
    async (req, res, next) => {
      try {
        const {
          atk,
          gid,
          pf,
          btt,
          wk,
          rc = 50,
          bn = 1,
          dtf = 0,
          dtt = Number.MAX_SAFE_INTEGER,
        } = req.body;
        const game = typeof gid === "string" ? byId.get(Number(gid)) : undefined;
        res.locals.gameId = game?.id;
        beginProtocol(res, req.path, req.body);
        if (
          !game ||
          String(game.id) !== gid ||
          pf !== "2" ||
          btt !== "2" ||
          wk !== "0_C" ||
          !Number.isSafeInteger(+bn) ||
          +bn < 1 ||
          +bn > 50 ||
          typeof atk !== "string" ||
          !atk ||
          atk.length > 64 ||
          +dtf < 0 ||
          !Number.isSafeInteger(+rc) ||
          +rc < 1 ||
          !Number.isSafeInteger(+dtf) ||
          !Number.isSafeInteger(+dtt) ||
          +dtf > +dtt
        )
          throw new SpinError("INVALID_REQUEST");
        const { userId, agentId, gameId, currencyType } = await rpc.getUser(atk, game.id);
        const query: SlotQuery = {
          userId,
          agentId,
          gameId,
          currencyType,
          from: +dtf,
          to: +dtt,
          page: +bn,
          size: Math.min(+rc, 50),
        };
        if (req.path.endsWith("/BetSummary/Get")) {
          const { count, debit, payout, lastId, lastTime } = await rpc.summary(query);
          const bs = {
            gid: gameId,
            bc: count,
            btba: debit / 100,
            btwa: payout / 100,
            btwla: (payout - debit) / 100,
            lbid: lastId,
          };
          const response = { dt: { lut: lastTime, bs }, err: null };
          webResponse(res, response);
          res.json(response);
          return;
        }
        const response = { dt: { bh: await rpc.history(query) }, err: null };
        webResponse(res, response);
        res.json(response);
      } catch (error) {
        next(error);
      }
    },
  );
  if (dev) {
    // 本地试玩会话不进入生产包；正式令牌由上游签发。
    const shell = await import("../../../cache/slots/shell");
    shell.mountShell(app, SHELL_GAMES, async (gameId, atk) => {
      const game = byId.get(gameId);
      if (!game) throw new SpinError("UNKNOWN_GAME");
      return game.balance(atk);
    }, { beginProtocol, webResponse });
  }
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    const code =
      error instanceof SpinError || error instanceof SlotRpcError
        ? error.message
        : error.status === 413
          ? "BODY_TOO_LARGE"
          : "INTERNAL_ERROR";
    const status =
      code === "INVALID_SESSION"
        ? 401
        : code === "WALLET_UNAVAILABLE" ||
            code === "POOL_INSUFFICIENT" ||
            error.status === 503 ||
            error.status === 504
          ? 503
          : code === "INTERNAL_ERROR"
            ? 500
            : code === "BODY_TOO_LARGE"
              ? 413
              : 400;
    if (status >= 500) log.error("slots failure", res.locals.requestId, error);
    else log.warn("slots rejected", res.locals.requestId, code);
    const response = { dt: null, err: { cd: code } };
    const { protocol } = res.locals;
    res.status(status);
    if (protocol?.path.startsWith("/web-api/")) webResponse(res, response);
    else if (protocol) {
      const tag = protocol.path.toLowerCase().includes("/v2/") ? "slots json" : "slots proto";
      log.info(tag, protocolLine({ ...protocol, status, response }));
    }
    res.json(response);
  };
  app.use(handleError);
  return app;
}
