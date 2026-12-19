import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { PUSH, SEND } from "../../game-server/src/messages";
import { endpoint, hallOperation, integer, launchSession, loopback, object } from "./player-smoke";
import { playHundred, playScratch } from "./player-runner/market";
import { createReport, type Group, type Report } from "./player-runner/report";
import { playSeat } from "./player-runner/seat";
import {
  pick,
  PlayerError,
  rows,
  seededRandom,
  socketPlayer,
  value,
  type Row,
  type Wire,
} from "./player-runner/wire";

const seat = "seat",
  hundred = "hundred",
  scratch = "scratch";
// name: [catalog gameType, wire roomType, category]
const games = {
  holdem: [19, 19, seat],
  zjh: [21, 25, seat],
  niuniu: [20, 24, seat],
  blackjack: [31, 31, seat],
  sgay: [32, 32, seat],
  sss: [27, 27, seat],
  mahjong: [26, 26, seat],
  "mahjong-cs": [28, 28, seat],
  "mahjong-hz": [30, 30, seat],
  baccarat: [1002, 58, hundred],
  "dragon-tiger": [1003, 59, hundred],
  "hundred-holdem": [1000, 50, hundred],
  "hundred-zjh": [1000, 51, hundred],
  "hundred-niuniu": [1000, 52, hundred],
  "hundred-blackjack": [1000, 60, hundred],
  "hundred-mahjong": [1000, 62, hundred],
  "arcade-bcbm": [1001, 53, hundred],
  "arcade-slwh": [1001, 54, hundred],
  "arcade-fqzs": [1001, 55, hundred],
  "arcade-mjzl": [1001, 56, hundred],
  "arcade-qwby": [1001, 57, hundred],
  "ggl-mjhl": [1004, 61, scratch],
  "ggl-queen": [1004, 63, scratch],
} as const;
type GameName = keyof typeof games;
const hosted = new Set([50, 51, 52, 60, 62]);
const envKey = (key: unknown) =>
  typeof key === "string" && /^[A-Z_][A-Z0-9_]*$/.test(key) ? key : "";
const ints = (input: unknown, label: string) =>
  Array.isArray(input) ? input.map((v) => integer(v, label)) : [];
const required = (condition: unknown, message: string) => {
  if (!condition) throw new PlayerError(message, "blocked");
};

function parseAccount(raw: Row) {
  const { alias, game, currency = "CNY" } = raw;
  required(typeof alias === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(alias), "账号别名格式无效");
  required(typeof game === "string" && Object.hasOwn(games, game), "账号游戏未注册");
  required(typeof currency === "string" && /^[A-Z]{3,8}$/.test(currency), "币种格式无效");
  const defaults: Partial<Record<GameName, number>> = {
    zjh: 3,
    mahjong: 1,
    "mahjong-cs": 2,
    "hundred-holdem": 1,
    "hundred-zjh": 1,
    "hundred-niuniu": 1,
  };
  const playMode = integer(raw.playMode ?? defaults[game as GameName] ?? 0, "玩法", 0, 20);
  required(game !== "blackjack" || playMode === 0, "普通二十一点只支持玩法 0");
  required(game !== "holdem" || playMode === 0, "普通德州只支持玩法 0");
  return {
    alias: alias as string,
    game: game as GameName,
    currency: currency as string,
    uid: raw.uid === undefined ? undefined : integer(raw.uid, "UID"),
    launchEnv: envKey(raw.launchEnv),
    tokenEnv: envKey(raw.tokenEnv),
    playMode,
    configs: ints(raw.configs, "配置号"),
    rooms: ints(raw.rooms, "房号"),
    carry: ints(raw.carry ?? [2000, 5000, 10000, 20000], "带入积分"),
    minBet: integer(raw.minBet ?? 100, "最低注额"),
    requireCoverage: raw.requireCoverage === true,
  };
}
type Account = ReturnType<typeof parseAccount>;

async function main() {
  const { values } = parseArgs({
    options: {
      config: { type: "string" },
      execute: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "node --import tsx test/game-server/player-runner.ts --config PATH [--execute]\n" +
        "缺省只检查登录、场次和白名单。支持：" +
        Object.keys(games).join(", "),
    );
    return;
  }
  required(values.config, "请指定 --config");
  const raw = object(JSON.parse(await readFile(values.config!, "utf8")));
  const seed = integer(raw.seed ?? Date.now() >>> 0, "随机种子", 0, 0xffffffff);
  const execute = values.execute === true;
  const hall = endpoint(String(raw.hall ?? "http://127.0.0.1:11042"), ["http:", "https:"]);
  const local = loopback(hall);
  const wsOrigins = new Set(
    (Array.isArray(raw.wsOrigins) ? raw.wsOrigins : []).map(
      (url) => endpoint(String(url), ["ws:", "wss:"]).origin,
    ),
  );
  const insecureRead = !execute && raw.allowHttp === true;
  required(local || hall.protocol === "https:" || insecureRead, "远程执行需要 HTTPS 大厅");
  required(!execute || local || wsOrigins.size > 0, "远程执行需要 WSS 来源白名单");
  required(
    !execute || local || [...wsOrigins].every((origin) => origin.startsWith("wss:")),
    "远程执行只允许 WSS",
  );
  const accounts = rows(raw.accounts).map(parseAccount);
  required(accounts.length > 0 && accounts.length <= 64, "请配置 1 至 64 个测试账号");
  required(new Set(accounts.map((a) => a.alias)).size === accounts.length, "账号别名必须唯一");
  const namedUids = accounts.flatMap((a) => (a.uid === undefined ? [] : [a.uid]));
  required(new Set(namedUids).size === namedUids.length, "同一 UID 只能配置一次");
  for (const account of accounts) {
    required(account.launchEnv || account.uid, "账号缺少测试 UID 或启动地址环境变量");
    required(
      local || !execute || (account.configs.length > 0 && account.rooms.length > 0),
      "远程执行需配置房间配置号和实际房号白名单",
    );
  }
  const limitsRaw = object(raw.limits);
  const limit = (key: string, fallback: number) =>
    integer(limitsRaw[key] ?? (execute && !local ? undefined : fallback), key);
  const limits = {
    maxSingle: limit("maxSingle", 20000),
    maxTotal: limit("maxTotal", 100000),
    maxLoss: limit("maxLoss", 20000),
  };
  const parallel = integer(raw.parallel ?? 1, "同时会话数", 1, 20);
  const minRounds = integer(raw.minRounds ?? 3, "每桌最少局数", 1, 1000);
  const maxRounds = integer(
    raw.maxRounds ?? Math.max(8, minRounds),
    "每桌最多局数",
    minRounds,
    1000,
  );
  const visits = integer(raw.visits ?? 1, "入桌次数", 1, 100);
  const interval = integer(raw.summarySeconds ?? 60, "统计间隔", 5, 3600) * 1000;
  const timeout = integer(raw.timeoutSeconds ?? 240, "等待超时", 10, 1800) * 1000;
  const report = createReport(String(raw.output ?? "dist/player-runner"), seed);
  report.event("configuration", {
    execute,
    parallel,
    minRounds,
    maxRounds,
    visits,
    limits,
    accounts: accounts.map(
      ({ alias, game, currency, playMode, configs, rooms, carry, minBet, requireCoverage }) => ({
        alias,
        game,
        currency,
        playMode,
        configs,
        rooms,
        carry,
        minBet,
        requireCoverage,
      }),
    ),
  });
  const stop = { value: false };
  const stopSignal = () => {
    stop.value = true;
    console.log("停止发起新一局，等待当前操作确认");
  };
  process.once("SIGINT", stopSignal);
  process.once("SIGTERM", stopSignal);
  const timer = setInterval(() => report.summary(), interval);
  timer.unref();
  const seen = new Set<number>();
  const completed = await Promise.allSettled(
    Array.from({ length: Math.min(parallel, accounts.length) }, async (_, worker) => {
      for (let i = worker; i < accounts.length && !stop.value; i += parallel) {
        const account = accounts[i];
        await drive(account, seededRandom(seed ^ Math.imul(i + 1, 0x9e3779b9)), report);
      }
    }),
  ).finally(() => {
    clearInterval(timer);
    process.removeListener("SIGINT", stopSignal);
    process.removeListener("SIGTERM", stopSignal);
  });
  for (const result of completed)
    if (result.status === "rejected") {
      report.error({ stage: "runner" }, result.reason);
      process.exitCode = 1;
    }
  report.summary(true);
  console.log(JSON.stringify({ events: report.events, summary: report.summaries }));

  async function drive(account: Account, rng: () => number, log: Report) {
    const [catalog, roomType, category] = games[account.game];
    const state: { stage: string; inning?: number; msgid?: number } = { stage: "login" };
    const context = { account: account.alias, currency: account.currency, game: account.game };
    let group: Group | undefined;
    let mainSocket: Wire | undefined, extraSocket: Wire | undefined;
    try {
      const launchUrl = account.launchEnv && process.env[account.launchEnv];
      if (launchUrl) {
        log.protect(launchUrl);
        const currency = endpoint(launchUrl, ["http:", "https:"], true).searchParams.get(
          "currencyType",
        );
        required(!currency || currency === account.currency, "启动入口币种与配置不符");
      }
      const session = account.launchEnv
        ? await launchSession(launchUrl || "", hall, local || insecureRead, (stage) => {
            state.stage = stage;
          })
        : undefined;
      required(!session || session.roomType === roomType, "启动入口与游戏房型不一致");
      const uid = session?.uid ?? account.uid!;
      required(!account.uid || account.uid === uid, "签发 UID 与配置不符");
      required(!seen.has(uid), "同一 UID 只能配置一次");
      seen.add(uid);
      const token =
        session?.token ??
        (account.tokenEnv ? process.env[account.tokenEnv] : local ? `dev-${uid}` : undefined);
      required(token, "缺少登录凭证");
      log.protect(token!);
      const call = (op: number, params?: Record<string, string>) =>
        hallOperation(hall, uid, token!, op, params);
      state.stage = "hall-profile";
      const profile = object(await call(53));
      if (Number(profile.userId ?? profile.uid) !== uid)
        throw new PlayerError("大厅鉴权失败", "rejected");
      let wallet = value(profile.walletAmount);
      if (wallet === undefined || wallet < 0)
        throw new PlayerError("大厅未返回可用余额", "protocol");
      state.stage = "hall-room-list";
      const filters = {
        gameType: String(catalog),
        roomType: String(roomType),
        playMode: String(account.playMode),
      };
      const catalogResponse = await call(38, filters);
      const choices = rows(catalogResponse)
        .flatMap((g) => rows(g.roomInfoData))
        .filter(
          (row) =>
            Number(row.roomType) === roomType &&
            Number(row.playMode ?? 0) === account.playMode &&
            (account.configs.length === 0 ||
              account.configs.includes(Number(row.gameRoomConfigId))) &&
            (category !== seat ||
              !(Number(row.carryMin) > 0) ||
              account.carry.some((amount) => amount >= Number(row.carryMin))),
        );
      required(choices.length > 0, "没有符合配置白名单的开放场次");
      log.event("catalog", {
        ...context,
        choices: choices.map((row) => ({ config: row.gameRoomConfigId, index: row.roomIndex })),
        execute,
      });
      if (!execute) return;
      const visitedConfigs = new Set<number>();
      for (let visit = 0; visit < visits && !stop.value; visit++) {
        state.stage = "hall-allocate";
        state.inning = undefined;
        state.msgid = undefined;
        const unvisited =
          account.requireCoverage && category === hundred
            ? choices.filter((row) => !visitedConfigs.has(Number(row.gameRoomConfigId)))
            : [];
        const choice = pick(unvisited.length ? unvisited : choices, rng)!;
        const config = integer(choice.gameRoomConfigId, "配置号");
        const index = integer(choice.roomIndex ?? 0, "桌序", 0);
        const route = object(
          await call(45, {
            ...filters,
            gameType: String(roomType),
            gameRoomConfigId: String(config),
            roomIndex: String(index),
          }),
        );
        const primaryId = integer(route.roomId, "实际房号");
        const primaryType = integer(route.roomType, "实际房型");
        const hasHost = category === hundred && hosted.has(roomType);
        if (!hasHost && (primaryType !== roomType || Number(route.gameRoomConfigId) !== config))
          throw new PlayerError("分房返回其他游戏或配置", "protocol");
        if (!local && !hasHost && !account.rooms.includes(primaryId))
          throw new PlayerError("分房返回的房号不在白名单", "blocked");
        const protocol = hall.protocol === "https:" ? "wss:" : "ws:";
        function address(rawAddress: unknown) {
          if (typeof rawAddress !== "string" || !rawAddress)
            throw new PlayerError("大厅未返回游戏服来源", "protocol");
          const url = endpoint(
            /^[a-z]+:\/\//i.test(rawAddress) ? rawAddress : protocol + "//" + rawAddress,
            ["ws:", "wss:"],
          );
          if (
            (local && !loopback(url)) ||
            (!local && (url.protocol !== "wss:" || !wsOrigins.has(url.origin)))
          )
            throw new PlayerError("游戏服来源不在白名单", "blocked");
          return url;
        }
        const loginBody = {
          roomId: primaryId,
          roomType: primaryType,
          userId: uid,
          userToken: token,
          openId: String(uid),
          isOb: true,
          openHundredGame: hasHost,
        };
        async function openWire(url: URL, onSocket: (wire: Wire) => void, auxiliary = false) {
          const wire = socketPlayer(url, hall.origin, (message) => {
            if (message.id === 9999)
              log.event("server-reject", {
                ...context,
                roomId: group?.roomId ?? primaryId,
                inning: state.inning,
                msgid: message.id,
                code: value(object(message.body).msgCode),
              });
          });
          onSocket(wire);
          await wire.waitOpen();
          const { opType } = object(
            (
              await wire.request(
                SEND.ROOM_LOGIN,
                { ...loginBody, ...(auxiliary && { auxiliaryOnly: true }) },
                PUSH.ROOM_LOGIN,
              )
            ).body,
          );
          if (opType !== 0)
            throw new PlayerError("游戏服登录拒绝", "rejected", PUSH.ROOM_LOGIN, value(opType));
          return wire;
        }
        state.stage = "game-login";
        const primary = address(route.domain);
        const wire = await openWire(primary, (socket) => {
          mainSocket = socket;
        });
        const first = wire.cursor();
        state.stage = "game-join";
        const joined = object(
          (
            await wire.request(
              SEND.SEND_JOIN_ROOM,
              { roomId: primaryId, roomType: primaryType, isOb: true, openHundredGame: hasHost },
              PUSH.ROOM_TYPE_RESULT,
            )
          ).body,
        );
        if (Number(joined.roomId) !== primaryId || Number(joined.roomType) !== primaryType)
          throw new PlayerError("进房回执的房号或房型不匹配", "protocol", PUSH.ROOM_TYPE_RESULT);
        let activeWire = wire,
          roomId = primaryId;
        if (hasHost) {
          state.stage = "hundred-discovery";
          if (route.hundredDomain && address(route.hundredDomain).href !== primary.href)
            activeWire = await openWire(
              address(route.hundredDomain),
              (socket) => {
                extraSocket = socket;
              },
              true,
            );
          const listing = await activeWire.request(
            SEND.GR_GET_ALL_ROOMS_REQ,
            { roomType },
            PUSH.GR_GET_ALL_ROOMS_RES,
          );
          const candidates = rows(listing.body).filter(
            (row) =>
              Number(row.roomType) === roomType &&
              (row.gameRoomConfigId === undefined
                ? Number(row.roomIndex) === index
                : Number(row.gameRoomConfigId) === config) &&
              (row.playMode === undefined || Number(row.playMode) === account.playMode) &&
              (local || account.rooms.includes(Number(row.roomId))),
          );
          if (!candidates.length)
            throw new PlayerError("未发现配置白名单内的百人目标桌", "blocked");
          roomId = integer(pick(candidates, rng)!.roomId, "百人目标房号");
        }
        group = { ...context, roomId, config, playMode: account.playMode };
        const ledger = log.forGroup(group);
        const openingNet = ledger.net;
        ledger.wallet = wallet;
        ledger.hallBalanceReconciled = false;
        const run = {
          group,
          uid,
          roomType,
          wire: activeWire,
          report: log,
          state,
          limits,
          wallet,
          rng,
          rounds: minRounds + Math.floor(rng() * (maxRounds - minRounds + 1)),
          timeout,
          carry: account.carry,
          stopped: () => stop.value,
        };
        log.event("room", { ...group, rounds: run.rounds });
        const finished =
          category === seat
            ? await playSeat(run, object(joined.conf), first)
            : category === scratch
              ? await playScratch(run)
              : await playHundred(
                  run,
                  Math.max(account.minBet, value(choice.minBet ?? choice.minDenomination) ?? 0),
                );
        log.event("room-finished", { ...group, rounds: finished, requested: run.rounds });
        if (finished < run.rounds && !stop.value) {
          log.event("room-short", { ...group, rounds: finished, requested: run.rounds });
          if (finished === 0) throw new PlayerError("未完成有效牌局", "blocked");
        }
        await extraSocket?.close();
        extraSocket = undefined;
        await wire.close();
        mainSocket = undefined;
        state.stage = "hall-recheck";
        const after = object(await call(53));
        const observed = value(after.walletAmount);
        if (
          observed === undefined ||
          Number(after.userId ?? after.uid) !== uid ||
          observed !== wallet + ledger.net - openingNet
        )
          throw new PlayerError("离桌后大厅余额与本轮净额不一致，需核验", "accounting");
        wallet = observed;
        ledger.wallet = wallet;
        ledger.hallBalanceReconciled = true;
        log.event("hall-balance", { ...group, wallet });
        visitedConfigs.add(config);
      }
      if (account.requireCoverage && category === hundred && !stop.value) {
        state.stage = "coverage";
        const wanted = account.configs.length
          ? account.configs
          : [...new Set(choices.map((row) => Number(row.gameRoomConfigId)))];
        const unvisited = wanted.filter((id) => !visitedConfigs.has(id));
        if (unvisited.length)
          log.event("coverage-unvisited-configs", { ...context, configs: unvisited });
        if (unvisited.length || !log.covered(account.alias, account.game))
          throw new PlayerError("仍有场次或点位未收到成功下注和结算，见覆盖汇总", "blocked");
      }
    } catch (error) {
      log.error(
        { ...context, ...(group ?? {}), ...state, pending: group && log.forGroup(group).exposure },
        error,
      );
      process.exitCode = 1;
    } finally {
      await extraSocket?.close();
      await mainSocket?.close();
    }
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    const e = error instanceof Error ? error : new Error("未知程序异常");
    // Do not print JSON parser snippets or command-line URLs that may contain credentials.
    const message = error instanceof PlayerError ? e.message : "测试工具初始化失败";
    console.error(
      JSON.stringify({
        stage: "initialization",
        message,
        stack: e.stack?.split("\n").slice(1).join("\n"),
      }),
    );
    process.exitCode = 1;
  }
}
