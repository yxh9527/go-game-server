import type { NextFunction } from "express";
import type {
  HallHttpRuntime,
  HallHttpParams,
  HallHttpRequest,
  HallHttpResponse,
  HallHttpHandler,
  HallHttpWork,
  HallHttpError,
  HallMatchRow,
  HallPoolRoom,
  HallWebRuntime,
} from "./types";
import type { RoomRouteRequest, GameRuntime } from "../../shared/types";
import { resolveRoomGameRoute, type FinanceRouteIndex } from "../../shared/rpc/game-routes";
import {
  gameServerForRoom,
  normalizeGameServers,
  POOLED_ROOM_TYPES,
  discoverGameServers,
  isHundredRoomType,
  hundredGameServerForAgent,
} from "../../shared/game-server-routing";
import { assertHoldemPlayable } from "../../shared/holdem-room";
import { queryGameHistoryDetail } from "../../shared/game-history-detail";
import * as decode from "./decode";
import * as toClient from "./to-client";
import * as roomMod from "./rooms";
import * as web from "./web";
import * as fairCode from "./fair-code";
import * as smartBet from "./smart-bet";
import * as userCenter from "./user-center";
import { matchRequest } from "./match-client";
import * as roomPool from "./room-pool";
import { createRoomPopulation } from "./room-population";
import { smartBetPage } from "./smart-bet-page";
import express from "express";

// The electronic menu is 46 in the UI, but both list and entry requests use 2000.
const electronicGameType = 2000;
// Keep the published catalog order. A missing rank excludes the game from that tab.
const electronicCatalog = [
  {
    gameType: electronicGameType,
    slotList: [
      { platGameId: 135, hotSeq: 1 },
      { platGameId: 74, hotSeq: 2 },
      { platGameId: 65, hotSeq: 3 },
      { platGameId: 84, hotSeq: 4 },
      { platGameId: 87, hotSeq: 5 },
      { platGameId: 104, hotSeq: 6, newSeq: 2 },
      { platGameId: 67, hotSeq: 8, newSeq: 10 },
      { platGameId: 106, hotSeq: 7 },
      { platGameId: 89, hotSeq: 10 },
      { platGameId: 54, hotSeq: 12 },
      { platGameId: 1312883, hotSeq: 9 },
      { platGameId: 117, hotSeq: 11, newSeq: 1 },
      { platGameId: 1508783, hotSeq: 14 },
      { platGameId: 98, hotSeq: 13, newSeq: 5 },
      { platGameId: 1695365, newSeq: 4 },
      { platGameId: 1623475, hotSeq: 16 },
      { platGameId: 75, hotSeq: 15, newSeq: 7 },
      { platGameId: 48, newSeq: 3 },
      { platGameId: 127 },
      { platGameId: 1543462, newSeq: 6 },
      { platGameId: 1451122 },
      { platGameId: 68 },
      { platGameId: 85, newSeq: 9 },
      { platGameId: 60 },
      { platGameId: 24 },
      { platGameId: 1879752, newSeq: 8 },
    ],
  },
];

// Only fixed phase names and elapsed times are exposed, never request data.
type EntryDurations = Record<string, number>;
async function timed<T>(times: EntryDurations, phase: string, work: () => Promise<T>) {
  const start = performance.now();
  try {
    return await work();
  } finally {
    times[phase] = Math.round(performance.now() - start);
  }
}

export async function createHttpHandlers(
  runtime: HallHttpRuntime,
  financeRoutes: FinanceRouteIndex | null,
) {
  const population = createRoomPopulation(runtime.config.room_population);
  const rooms = roomMod.createRoomLogic(decode);
  // This source-only adapter does not exist in the production bundle.
  const localRecords =
    runtime.env === "dev" ? await import("../../cache/hall/record-detail") : null;

  const app = express.Router();
  app.get("/smart-bet", (_req: HallHttpRequest, res: HallHttpResponse) =>
    res.set("Cache-Control", "no-store").type("html").send(smartBetPage),
  );
  app.post("/internal/v1/smart-bet", async (req: HallHttpRequest, res: HallHttpResponse) => {
    try {
      const data = await roomPool.requestRoomPool(
        runtime,
        { userId: req.body?.userId, token: req.body?.token },
        "smart-bet",
        { request: req.body?.request || {} },
      );
      res.set("Cache-Control", "no-store").json({ msgCode: 200, errMsg: null, data });
    } catch (error) {
      res.set("Cache-Control", "no-store").json({
        msgCode: (error as HallHttpError).code || 503,
        errMsg: (error as HallHttpError).message,
        data: null,
      });
    }
  });
  app.get("/health", (_req: HallHttpRequest, res: HallHttpResponse) => {
    res.json({
      code: 0,
      msg: "ok",
      data: {
        service: "hall",
        env: runtime.env,
        matches: runtime.matchStore.listMatches().length,
        rooms: runtime.roomStore.list().length,
      },
    });
  });

  app.post(
    "/api/internal/v1/game-room-route",
    async (req: HallHttpRequest, res: HallHttpResponse) => {
      res.set("Cache-Control", "no-store");
      try {
        const body = req.body || {},
          uid = Number(body.userId),
          matchId = Number(body.mttId),
          roomId = Number(body.roomId);
        const token = body.token || body.userToken,
          gateway = runtime.gateway || runtime.rpc?.gateway;
        if (!token || ![uid, matchId, roomId].every((n) => Number.isSafeInteger(n) && n > 0))
          throw Object.assign(new Error("缺少有效的登录或房间信息"), { status: 400 });
        const auth = await gateway!.authenticate!(token, uid);
        if (!auth.success || Number(auth.userId) !== uid)
          throw Object.assign(new Error("登录凭证无效"), { status: 401 });
        const profile = await gateway!.getLoginData!(uid);
        // Refresh through match authority for transfers; regular hall lists still
        // read only their resident snapshot. Never accept a caller-supplied host.
        await matchRequest(runtime, { championshipsConfigId: matchId, userId: uid, token });
        const match = runtime.matchStore.getMatch(matchId),
          player = runtime.matchStore.getPlayer(matchId, uid);
        const table = runtime.matchStore
          .getTables(matchId)
          .find((row) => Number(row.room_id) === roomId);
        if (
          !match ||
          Number(match.agent_id) !== Number(profile.agentId) ||
          ![2, 3].includes(Number(match.state)) ||
          !table ||
          (body.isOb !== true && Number(player?.room_id) !== roomId)
        )
          throw Object.assign(new Error("目标比赛桌不在当前授权范围"), { status: 403 });
        const nodes = await discoverGameServers(runtime as GameRuntime),
          node = nodes.find((item) => item.id === table.gameServerId);
        if (!node) throw Object.assign(new Error("目标比赛实例不可用"), { status: 503 });
        const domain = web.publicGameServerDomain(node);
        const auxiliary = await hundredGameServerForAgent(
          runtime as GameRuntime,
          profile.agentId as number,
        );
        res.json({
          msgCode: 200,
          errMsg: null,
          data: {
            roomId,
            roomType: 101,
            mttId: matchId,
            domain,
            shield: domain,
            public_ws_url: node.public_ws_url,
            hundredDomain: web.publicGameServerDomain(auxiliary, true),
          },
        });
      } catch (error) {
        res.json({
          msgCode: (error as HallHttpError).status || (error as HallHttpError).code || 503,
          errMsg: (error as HallHttpError).message,
          data: null,
        });
      }
    },
  );

  async function handleDo(req: HallHttpRequest, res: HallHttpResponse) {
    const params: HallHttpParams = {
      ...decode.decodeParams(req.query.param),
      ...req.query,
    };
    const op = decode.num(params.op, 0);
    delete params._matchAgent;
    if ([35, 36].includes(op)) {
      const gateway = runtime.gateway || runtime.rpc?.gateway,
        uid = Number(params.userId),
        token = params.token || params.userToken;
      if (gateway && uid > 0 && token) {
        const auth = await gateway!.authenticate!(token, uid);
        if (!auth.success || Number(auth.userId) !== uid) {
          res.json({ msgCode: 401, errMsg: "登录凭证无效", data: null });
          return;
        }
        const profile = await gateway!.getLoginData!(uid);
        params._matchAgent = Number(profile.agentId);
      } else if (runtime.env === "dev") params._matchAgent = 1;
      else {
        res.json({ msgCode: 401, errMsg: "缺少登录凭证", data: null });
        return;
      }
    }
    if ([42, 43, 48].includes(op)) {
      try {
        if ([42, 48].includes(op) && ![1, 2].includes(Number(params.type)))
          throw Object.assign(new Error("该报名支付方式尚未开放"), { code: 400 });
        await matchRequest(
          runtime,
          params,
          op === 43 ? "unregister" : op === 48 ? "reenter" : "register",
        );
        res.set("Cache-Control", "no-store").json({ msgCode: 200, errMsg: null, data: [] });
      } catch (error) {
        res.set("Cache-Control", "no-store").json({
          msgCode: (error as HallHttpError).code || 503,
          errMsg: (error as HallHttpError).message,
          data: null,
        });
      }
      return;
    }
    if (op === 71) {
      res.set("Cache-Control", "no-store").json(await smartBet.smartBetRequest(runtime, params));
      return;
    }
    if (op === 29) {
      res.set("Cache-Control", "no-store").json(await fairCode.requestFairCode(runtime, params));
      return;
    }
    if ([27, 28, 30, 31, 39, 40, 51, 52].includes(op)) {
      res
        .set("Cache-Control", "no-store")
        .json(await userCenter.userCenterResponse(runtime, op, params));
      return;
    }
    if (op === 8165) {
      res
        .set("Cache-Control", "no-store")
        .json(await userCenter.userCenterProfileResponse(runtime, params));
      return;
    }
    if (op === 81652) {
      try {
        const data = await roomPool.requestRoomPool(runtime, params, "player-records", {
          roomId: Number(params.roomId),
          targetUid: Number(params.targetUid),
          pageNum: Number(params.pageNum || 1),
          pageSize: Number(params.pageSize || 10),
        });
        res.set("Cache-Control", "no-store").json({ msgCode: 200, errMsg: null, data });
      } catch (error) {
        res.set("Cache-Control", "no-store").json({
          msgCode: (error as HallHttpError).code || 503,
          errMsg: (error as HallHttpError).message,
          data: null,
        });
      }
      return;
    }
    if (op === 81651) {
      try {
        const data = await roomPool.requestRoomPool(
          runtime,
          { ...params, userId: params.userId ?? params.uid },
          "player-profile",
          {
            roomId: Number(params.roomId),
            targetUid: Number(params.targetUid),
          },
        );
        res.set("Cache-Control", "no-store").json({ msgCode: 200, errMsg: null, data });
      } catch (error) {
        res.set("Cache-Control", "no-store").json({
          msgCode: (error as HallHttpError).code || 503,
          errMsg: (error as HallHttpError).message,
          data: null,
        });
      }
      return;
    }
    if (op === 46 && runtime.env === "prod") {
      try {
        const gateway = runtime.gateway || runtime.rpc?.gateway,
          userId = Number(params.userId),
          token = params.token || params.userToken,
          roomType = Number(params.roomType);
        if (!token || !Number.isSafeInteger(userId) || userId <= 0)
          throw Object.assign(new Error("缺少登录凭证"), { status: 401 });
        const auth = await gateway!.authenticate!(token, userId);
        if (!auth.success || Number(auth.userId) !== userId)
          throw Object.assign(new Error("登录凭证无效"), { status: 401 });
        let data;
        const roomId = Number(params.gameRoomId || params.roomId),
          inningNum = Number(params.inningNum),
          roomTypeProvided = params.roomType != null && params.roomType !== "";
        let roomHistoryRead = false;
        if (
          (!roomTypeProvided || [19, 25, 26, 28, 30, 32].includes(roomType)) &&
          Number.isSafeInteger(roomId) &&
          roomId > 0 &&
          Number.isSafeInteger(inningNum) &&
          inningNum > 0
        ) {
          try {
            data = await roomPool.requestRoomPool(
              runtime,
              { userId, token },
              "room-history-detail",
              { roomId, ...(roomTypeProvided ? { roomType } : {}), inningNum },
            );
            roomHistoryRead = true;
          } catch (error) {
            const code = Number((error as HallHttpError).code || (error as HallHttpError).status);
            if (roomType === 19 || ![403, 404, 409].includes(code)) throw error;
          }
        }
        if (roomType === 19 && !roomHistoryRead) {
          if (
            !Number.isSafeInteger(roomId) ||
            roomId <= 0 ||
            !Number.isSafeInteger(inningNum) ||
            inningNum <= 0
          )
            throw Object.assign(new Error("无效房间或牌局编号"), { status: 400 });
          throw Object.assign(new Error("没有找到当前房间的牌局回顾"), { status: 404 });
        }
        if (!roomHistoryRead) {
          const profile = await gateway!.getLoginData!(userId);
          data = await queryGameHistoryDetail(
            runtime,
            {
              userId,
              agentId: Number(profile.agentId),
              currency: (profile.currency as { symbol?: string } | undefined)?.symbol || "CNY",
            },
            params,
          );
        }
        res
          .set("Cache-Control", "no-store")
          .json(
            data
              ? { msgCode: 200, errMsg: null, data }
              : { msgCode: 404, errMsg: "没有找到授权范围内的完整牌局回放", data: null },
          );
      } catch (error) {
        res.set("Cache-Control", "no-store").json({
          msgCode: (error as HallHttpError).status || (error as HallHttpError).code || 503,
          errMsg: (error as HallHttpError).message,
          data: null,
        });
      }
      return;
    }
    if (op === 46 && runtime.env === "dev") {
      const gameRoomId = decode.num(params.gameRoomId, 0);
      const inningNum = decode.num(params.inningNum, 0);
      const data = await localRecords!.getDevHoldemRecordDetail(
        runtime,
        gameRoomId,
        inningNum,
        params,
      );
      res
        .set("Cache-Control", "no-store")
        .json(
          data
            ? { msgCode: 200, errMsg: null, data }
            : { msgCode: 404, errMsg: "开发环境没有找到这局牌的详情记录", data: null },
        );
      return;
    }
    const userId = decode.num(params.userId ?? req.query.userId, 0);
    let data: unknown;
    const started = performance.now();
    const times: EntryDurations = {};
    try {
      // Separate dev processes have separate in-memory buses. Production receives Redis snapshots.
      if (
        runtime.env === "dev" &&
        [35, 36].includes(op) &&
        params.userId &&
        (params.token || params.userToken)
      ) {
        try {
          await matchRequest(runtime, params);
        } catch (error) {
          runtime.log.error("dev match refresh failed", (error as HallHttpError).message);
        }
      }
      data = await dispatch(op, params, userId, req, times);
      if (op === 53 || op === 45 || op === 54) {
        times.total = Math.round(performance.now() - started);
        res.set("Server-Timing", Object.entries(times).map(([name, ms]) => name + ";dur=" + ms).join(", "));
      }
    } catch (error) {
      if (([38, 45, 49, 53].includes(op) && (error as HallHttpError).code) || op === 44) {
        res.set("Cache-Control", "no-store").json({
          msgCode: Number.isInteger((error as HallHttpError).code)
            ? (error as HallHttpError).code
            : (error as HallHttpError).status || 503,
          errMsg: (error as HallHttpError).message,
          data: null,
        });
        return;
      }
      throw error;
    } finally {
      if (op === 53 || op === 45 || op === 54) {
        const duration = Math.round(performance.now() - started);
        if (duration >= 300) runtime.log.warn?.("slow hall entry", { op, durationMs: duration, ...times });
      }
    }
    res.set("Cache-Control", "no-store").json({ msgCode: 200, errMsg: null, data });
  }

  async function dispatch(
    op: number,
    params: HallHttpParams,
    userId: number,
    req: HallHttpRequest,
    times: EntryDurations,
  ) {
    switch (op) {
      case 35:
        return listMatches(params, userId);
      case 36:
        return matchDetail(params, userId);
      case 38:
        return roomList(params);
      case 42:
        return [];
      case 44:
        return tournamentTickets(params, userId);
      case 62:
      case 63:
        return [];
      case 45:
        return enterRoom(params, req, times);
      case 49:
        return clubInfo(params, userId);
      case 53:
        return loginInfo(params, userId, times, req);
      case 54:
        return wallet(userId, params, times);
      default:
        return [];
    }
  }

  function matchDomain(row: HallMatchRow, userId: number) {
    if (row.game_server_instance_id === "distributed") {
      const player = runtime.matchStore.getPlayer(row.id, userId),
        tables = runtime.matchStore.getTables(row.id);
      const table =
        tables.find((item) => Number(item.room_id) === Number(player?.room_id)) || tables[0];
      return table?.domain || null;
    }
    return runtime.config.public?.game_ws_url
      ? web.publicGameServerForMatch(
          runtime.config,
          row.agent_id || (runtime.env === "dev" ? 1 : 0),
          row.id,
          row.game_server_instance_id as string | undefined,
        )
      : null;
  }

  function listMatches(params: HallHttpParams, userId: number) {
    const now = Date.now();
    return runtime.matchStore
      .listMatches()
      .filter(
        (row) => Number(row.agent_id || (runtime.env === "dev" ? 1 : 0)) === params._matchAgent,
      )
      .filter((row) => toClient.isListedMatch(row, now))
      .sort(
        (a, b) =>
          decode.num(a.sort_index, 0) - decode.num(b.sort_index, 0) ||
          decode.num(a.id, 0) - decode.num(b.id, 0),
      )
      .map((row) =>
        toClient.toClientMatch(row, {
          player: runtime.matchStore.getPlayer(row.id, userId),
          players: runtime.matchStore.getPlayers(row.id),
          tables: runtime.matchStore.getTables(row.id),
          award: runtime.matchStore.getAward(row.award_id),
          blinds: runtime.matchStore.getBlinds(row.blinds_id),
          gameServer: runtime.config.game_server,
          publicGameServer: matchDomain(row, userId),
        }),
      );
  }

  function matchDetail(params: HallHttpParams, userId: number) {
    const id = decode.num(params.championshipsConfigId ?? params.id, 0);
    const row = runtime.matchStore.getMatch(id);
    if (!row || Number(row.agent_id || (runtime.env === "dev" ? 1 : 0)) !== params._matchAgent) {
      return [];
    }
    return toClient.toClientMatch(row, {
      player: runtime.matchStore.getPlayer(row.id, userId),
      players: runtime.matchStore.getPlayers(row.id),
      tables: runtime.matchStore.getTables(row.id),
      award: runtime.matchStore.getAward(row.award_id),
      blinds: runtime.matchStore.getBlinds(row.blinds_id),
      gameServer: runtime.config.game_server,
      publicGameServer: matchDomain(row, userId),
    });
  }

  async function roomList(params: HallHttpParams) {
    const gameType = decode.num(params.gameType, 0);
    if (gameType === electronicGameType) return electronicCatalog;
    const selected = rooms.filterRooms(runtime.roomStore.list(), params);
    // Display population is shared by all games. Real occupancy is consulted
    // only when disabled; listing never creates or wakes a game room.
    const poolRooms =
      !population.enabled &&
      selected.some((row) => [19, 24, 25, 32].includes(Number(row.room_type))) &&
      params.userId &&
      (params.token || params.userToken)
        ? await roomPool.requestRoomPool(runtime, params, "list")
        : [];
    const hundredRooms =
      selected.some((row) => [1000, 1001, 1002, 1003].includes(Number(row.game_type))) &&
      params.userId &&
      (params.token || params.userToken) &&
      (runtime.config.hundred_server || runtime.config.game_server)
        ? await roomPool.requestRoomPool(runtime, params, "hundred-list", {
            gameType,
            ...(params.roomType ? { roomType: Number(params.roomType) } : {}),
          })
        : [];
    const now = Date.now();
    return [
      {
        gameType,
        roomClassifications: [],
        roomInfoData: selected.map((row) => {
          const result = toClient.toClientRoom(row);
          const liveHundred = hundredRooms.find(
            (room) =>
              room.gameRoomConfigId === Number(row.game_room_config_id) &&
              room.roomType === Number(row.room_type) &&
              room.roomIndex === Number(row.room_index || 0),
          );
          if (liveHundred) Object.assign(result, liveHundred);
          if (!population.enabled && [19, 24, 25, 32].includes(Number(row.room_type))) {
            const live = poolRooms.filter(
              (table: HallPoolRoom) =>
                table.gameRoomConfigId === Number(row.game_room_config_id) &&
                table.roomType === Number(row.room_type),
            );
            result.totalPeople = live.reduce(
              (sum, table: HallPoolRoom) => sum + table.totalPeople,
              0,
            );
          }
          return population.decorate(result, row, now);
        }),
        maintenanceInfoMsg: '{"endDate":"","isWhite":false,"itemList":[]}',
        privateRoomOpen: false,
        hundredDomain:
          hundredRooms[0]?.hundredDomain ||
          (runtime.config.game_servers?.[0]?.public_hundred_ws_url
            ? web.publicGameServerDomain(runtime.config.game_servers[0], true)
            : web.publicHundredWsHost(null, runtime.config, runtime.env) || null),
        hundredShield: null,
        classifications: null,
      },
    ];
  }

  async function getSlotsGameUrl(params: HallHttpParams, req: HallHttpRequest): Promise<string> {
    const id = Number(params.playMode);
    if (!electronicCatalog[0].slotList.some((game) => game.platGameId === id))
      throw Object.assign(new Error("Unknown electronic game"), { code: 404 });

    if (runtime.env === "dev") {
      const host = req.get("host") || "127.0.0.1:11042";
      const url = new URL(`/${id}/index.html`, `${req.protocol}://${host}`);
      url.search = new URLSearchParams({
        l: "zh",
        ot: "local",
        btt: "2",
        or: `//${host}`,
        gid: String(id),
        uid: String(params.userId || params.uid || "10001"),
      }).toString();
      return url.href;
    }

    const gateway = runtime.gateway || runtime.rpc?.gateway;
    if (!gateway?.getSlotsGameUrl || !gateway.authenticate)
      throw Object.assign(new Error("电子启动服务未配置"), { code: 503 });
    const uid = Number(params.userId ?? params.uid);
    const token = params.token || params.userToken;
    if (!Number.isSafeInteger(uid) || uid <= 0 || typeof token !== "string" || !token)
      throw Object.assign(new Error("缺少登录凭证"), { code: 401 });
    const auth = await gateway.authenticate(token, uid);
    if (!auth.success || auth.userId !== uid)
      throw Object.assign(new Error("登录凭证无效"), { code: 401 });

    // 保留签发方原始 URL 和查询参数，不能用试玩参数重组或重签。
    const signed = await gateway.getSlotsGameUrl(uid, id);
    const url = URL.parse(signed);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:"))
      throw Object.assign(new Error("电子启动地址无效"), { code: 502 });
    return signed;
  }

  async function enterRoom(params: HallHttpParams, req: HallHttpRequest, times: EntryDurations) {
    if (Number(params.gameType) === electronicGameType)
      return { gameUrl: await getSlotsGameUrl(params, req) };
    const selected = rooms.findRoom(runtime.roomStore.list(), params);
    if (!selected) {
      return [];
    }
    resolveRoomGameRoute(financeRoutes, selected);
    const openHundredGame = [50, 51, 52, 60, 62].includes(Number(selected.room_type));
    const row = openHundredGame
      ? rooms.hundredHostRoom(runtime.roomStore.list(), selected.room_type)
      : selected;
    if (!row) throw new Error("No ordinary room is configured for this hundred-game host");
    if (row !== selected) resolveRoomGameRoute(financeRoutes, row);
    if (Number(row.room_type) === 19) assertHoldemPlayable(row);
    // One directory snapshot for this request only. Owner resolution and
    // ordinary seat allocation do not depend on each other's replies.
    const multi =
      runtime.config.game_server_directory || (runtime.config.game_servers?.length as number) > 1;
    const gameServerNodes = await timed(times, "directory", () => discoverGameServers(runtime as GameRuntime));
    const pooled = (multi ? POOLED_ROOM_TYPES : [19, 24, 25, 32]).includes(Number(row.room_type));
    const [hundredOwner, allocation] = await Promise.all([
      multi ? timed(times, "owner", () =>
        roomPool.requestRoomPool(runtime, params, "hundred-owner", {}, gameServerNodes)) : null,
      pooled ? timed(times, "allocate", () => roomPool.requestRoomPool(runtime, params, "allocate", {
        gameRoomConfigId: Number(row.game_room_config_id),
        roomType: Number(row.room_type),
        roomIndex: openHundredGame
          ? (row.room_index ?? 0)
          : (params.roomIndex ?? row.room_index ?? 0),
        ...(multi && params.roomId ? { reconnectRoomId: Number(params.roomId) } : {}),
      }, gameServerNodes)) : null,
    ]);
    const roomId = allocation?.roomId || rooms.assignRoomId(row);
    const owner =
      isHundredRoomType(row.room_type) && hundredOwner
        ? hundredOwner
        : allocation?.gameServerId
          ? gameServerNodes.find((node) => node.id === allocation.gameServerId)
          : Number(row.room_type) === 101 && params.championshipsConfigId
            ? web.gameServerNodeForMatch(runtime.config, row.agent_id, params.championshipsConfigId)
            : gameServerForRoom(runtime.config, {
                roomId,
                roomType: row.room_type,
                gameId: row.game_id,
              } as RoomRouteRequest);
    const payload = rooms.enterRoomPayload(row, openHundredGame ? {} : params, {
      ...runtime.config,
      game_server: owner?.public_ws_url
        ? web.publicGameServerDomain(owner)
        : web.publicWsHost(req, runtime.config, runtime.env),
      hundred_server: hundredOwner?.public_hundred_ws_url
        ? web.publicGameServerDomain(hundredOwner, true)
        : owner?.public_hundred_ws_url
          ? web.publicGameServerDomain(owner, true)
          : web.publicHundredWsHost(req, runtime.config, runtime.env),
    });
    payload.roomId = roomId;
    if (multi) payload.shield = payload.domain;
    if (openHundredGame) payload.openHundredGame = true;
    if (allocation) {
      return {
        ...payload,
        roomId: allocation.roomId,
        roomType: allocation.roomType,
        roomIndex: allocation.roomIndex,
        gameRoomConfigId: allocation.gameRoomConfigId,
        playMode: allocation.playMode,
      };
    }
    return payload;
  }

  async function tournamentTickets(params: HallHttpParams, userId: number) {
    const common = runtime.rpc?.common,
      gateway = runtime.gateway || runtime.rpc?.gateway;
    if (runtime.env === "dev" && !common?.tournamentTickets) return [];
    const token = params.token || params.userToken;
    if (!token || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0)
      throw Object.assign(new Error("缺少登录凭证"), { status: 401 });
    const auth = await gateway!.authenticate!(token, Number(userId));
    if (!auth.success || Number(auth.userId) !== Number(userId))
      throw Object.assign(new Error("登录凭证无效"), { status: 401 });
    const profile = await gateway!.getLoginData!(Number(userId));
    if (!common?.tournamentTickets)
      throw Object.assign(new Error("正式门票查询尚未配置"), { status: 503 });
    const currency =
      typeof profile.currency === "string" ? profile.currency : profile.currency?.symbol;
    if (!currency && runtime.env === "prod")
      throw Object.assign(new Error("缺少权威账户币种"), { status: 503 });
    const rows = await common.tournamentTickets({
      userId: Number(userId),
      agentId: Number(profile.agentId),
      currency: currency || "CNY",
    });
    if (!Array.isArray(rows)) throw Object.assign(new Error("无效的门票查询响应"), { status: 503 });
    return rows;
  }

  async function wallet(userId: number, params: HallHttpParams, times: EntryDurations) {
    if (!userId) return { walletAmount: 0, ticketNums: 0 };
    async function readBalance() {
      try {
        if (runtime.env === "dev" && runtime.config.game_server && (params.token || params.userToken)) {
          const result = await roomPool.requestRoomPool(runtime, { ...params, userId }, "wallet");
          return Number(result.walletAmount) || 0;
        }
        return Number(await runtime.rpc.common.getBalance(userId)) || 0;
      } catch (err) {
        runtime.log.error("wallet balance failed", (err as HallHttpError).message);
        return 0;
      }
    }
    async function readTickets() {
      try {
        return Number(await runtime.rpc.lobby.countUnusedTickets(userId)) || 0;
      } catch (err) {
        runtime.log.error("wallet ticket query failed", (err as HallHttpError).message);
        return 0;
      }
    }
    const [walletAmount, ticketNums] = await Promise.all([
      timed(times, "balance", readBalance),
      timed(times, "tickets", readTickets),
    ]);
    return { walletAmount, ticketNums };
  }

  async function resumeRoom(
    params: HallHttpParams,
    uid: number,
    agentId: number,
    req: HallHttpRequest,
  ) {
    const config = runtime.config;
    if (
      !agentId ||
      (!config.game_server_directory && !config.game_servers?.length && !config.game_server)
    )
      return;
    const found = await roomPool.findResumeSeat(runtime, {
      userId: uid,
      token: params.token || params.userToken,
    });
    if (!found) return;
    const { seat, node } = found;
    if (
      !Number.isSafeInteger(seat.roomId) ||
      seat.roomId <= 0 ||
      (Number(params.roomId) > 0 && Number(params.roomId) !== seat.roomId) ||
      (Number(params.mttId) > 0 && Number(params.mttId) !== seat.mttId)
    )
      return;
    const multi = config.game_server_directory || (config.game_servers?.length || 0) > 1;
    const domain =
      web.publicGameServerDomain(node) || (!multi && web.publicWsHost(req, config, runtime.env));
    if (!domain) return;
    const hundredDomain = multi
      ? web.publicGameServerDomain(
          await hundredGameServerForAgent(runtime as GameRuntime, agentId),
          true,
        )
      : web.publicHundredWsHost(req, config, runtime.env) || domain;
    if (!hundredDomain) return;
    if (seat.roomType === 101) {
      if (!seat.mttId) return;
      const match = runtime.matchStore.getMatch(seat.mttId);
      const player = runtime.matchStore.getPlayer(seat.mttId, uid);
      const assignment = runtime.matchStore
        .getTables(seat.mttId)
        .find((table) => Number(table.room_id) === seat.roomId);
      if (
        Number(match?.agent_id) !== agentId ||
        ![2, 3].includes(Number(match?.state)) ||
        Number(player?.room_id) !== seat.roomId ||
        (match?.game_server_instance_id === "distributed" && assignment?.gameServerId !== node.id)
      )
        return;
      return {
        roomId: seat.roomId,
        roomType: 101,
        mttId: seat.mttId,
        playMode: 0,
        domain,
        shield: domain,
        hundredDomain,
      };
    }
    if (
      !POOLED_ROOM_TYPES.includes(seat.roomType) ||
      !seat.gameRoomConfigId ||
      Math.floor(seat.roomId / 10000) !== seat.gameRoomConfigId
    )
      return;
    const row = runtime.roomStore
      .list()
      .find(
        (item) =>
          Number(item.state ?? 1) === 1 &&
          Number(item.room_type) === seat.roomType &&
          Number(item.game_room_config_id) === seat.gameRoomConfigId,
      );
    if (!row) return;
    resolveRoomGameRoute(financeRoutes, row);
    const entry = rooms.enterRoomPayload(
      row,
      { roomIndex: seat.roomId % 10000 },
      { ...config, game_server: domain, hundred_server: hundredDomain },
    );
    return { ...entry, roomId: seat.roomId, playMode: seat.playMode, shield: domain };
  }

  async function loginInfo(
    params: HallHttpParams,
    userId: number,
    times: EntryDurations,
    req: HallHttpRequest,
  ) {
    const token = params.token || params.userToken || "";
    let uid = userId;
    let userName: unknown = "";
    let clubId = decode.num(params.clubId, 0);
    if (runtime.gateway) {
      const auth = await timed(times, "auth", () => runtime.gateway!.authenticate!(token, userId));
      if (!auth.success) {
        return {
          userId: 0,
          uid: 0,
          userToken: token,
          clubId: 0,
          gameIp: runtime.config.game_server || "",
          walletAmount: 0,
          ticketNums: 0,
          errMsg: auth.message,
        };
      }
      uid = auth.userId || userId;
    }
    const profileTask = runtime.gateway
      ? timed(times, "profile", () => runtime.gateway!.getLoginData!(uid))
      : null;
    const resume = async () => {
      if (!profileTask || !token || uid !== userId) return;
      const profile = await profileTask;
      return timed(times, "resume", async () => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            resumeRoom(params, uid, Number(profile.agentId), req),
            new Promise<undefined>((resolve) => {
              timeout = setTimeout(() => resolve(undefined), 700);
            }),
          ]);
        } catch {
          // Lookup is optional. A missing, ambiguous or unreachable owner
          // must leave the authenticated player in the hall.
          runtime.log.warn?.("hall resume lookup unavailable");
          return undefined;
        } finally {
          clearTimeout(timeout);
        }
      });
    };
    const [profile, w, roomInfo] = await Promise.all([
      profileTask,
      wallet(uid, params, times),
      resume(),
    ]);
    if (profile) {
      userName = profile.userName || "";
      clubId ||= Number(profile.clubId || profile.agentId) || 0;
    }
    return {
      userId: uid,
      uid,
      name: userName,
      userToken: token || `dev-${uid}`,
      openId: params.openId || String(uid || ""),
      clubId: clubId || (runtime.env === "dev" ? 1 : 0),
      hideGameMenus: null,
      ...(roomInfo && { roomInfo }),
      walletAmount: w.walletAmount,
      ticketNums: w.ticketNums,
    };
  }

  async function clubInfo(params: HallHttpParams, userId: number) {
    let clubId = decode.num(params.clubId, 0);
    const gateway = runtime.gateway || runtime.rpc?.gateway;
    if (gateway?.authenticate && gateway?.getLoginData) {
      const auth = await gateway!.authenticate!(params.token || params.userToken || "", userId);
      if (!auth.success || Number(auth.userId) !== userId)
        throw Object.assign(new Error("登录凭证无效"), { code: 401 });
      const profile = await gateway!.getLoginData!(userId);
      clubId ||= Number(profile.clubId || profile.agentId) || 0;
    }
    return {
      clubId: clubId || (runtime.env === "dev" ? 1 : 0),
      type: decode.num(params.type, 1),
      roomType: decode.num(params.roomType, 0),
      itemList: [],
    };
  }

  const wrap =
    (fn: HallHttpWork): HallHttpHandler =>
    (req: HallHttpRequest, res: HallHttpResponse, next: NextFunction) => {
      Promise.resolve(fn(req, res)).catch(next);
    };
  // The hall advertises its own HTTP line; game WebSocket routing stays with op=45.
  const lineBase = (runtime.config.public?.hall_url || "").replace(/\/$/, "") + "/api";
  app.get(["/open/line/list", "/api/open/line/list"], (_req, res) => {
    res.set("Cache-Control", "no-store").json({ msgCode: 200, data: [{ url: lineBase }] });
  });
  app.get(["/open/line/ping", "/api/open/line/ping"], (_req, res) => {
    res.set("Cache-Control", "no-store").sendStatus(204);
  });
  app.get("/internal/v1/do", wrap(handleDo));
  app.get("/api/internal/v1/do", wrap(handleDo));
  web.mountWeb(app, runtime as HallWebRuntime);
  return app;
}
