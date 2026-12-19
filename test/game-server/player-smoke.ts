import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import { decodeFrame, encodeFrame, MAX_FRAME_BYTES } from "../../game-server/src/codec";
import { winningAreas as baccaratAreas } from "../../game-server/src/games/baccarat/rules";
import { winningAreas as dragonTigerAreas } from "../../game-server/src/games/dragon-tiger/rules";
import { PUSH, SEND } from "../../game-server/src/messages";

type Payload = Record<string, unknown>;
type Message = { id: number; body: Payload; seq: number; inning: number; at: number };
class SmokeError extends Error {}

const betArea = 1;
const roomSnapshots = new Set<number>([PUSH.ENTER_RESPONSE, PUSH.GAME_STATE]);
const trackedReplies = new Set<number>([
  ...roomSnapshots,
  PUSH.ROOM_LOGIN,
  PUSH.ROOM_TYPE_RESULT,
  PUSH.ROOM_INFO,
  PUSH.DZPK_INNING_RESULT_PUSH,
  PUSH.BET_RESPONSE,
  PUSH.SHOWDOWN_POKERS,
]);

const games = {
  holdem: { roomType: 19, catalog: 19, config: null, index: 0 },
  baccarat: { roomType: 58, catalog: 1002, config: 140, index: 1 },
  "dragon-tiger": { roomType: 59, catalog: 1003, config: 172, index: 3 },
};
type GameName = keyof typeof games;

const stringOption = { type: "string" } as const;
const options = {
  game: stringOption,
  hall: stringOption,
  uid: stringOption,
  "room-config": stringOption,
  "room-index": stringOption,
  "room-id": stringOption,
  "play-mode": stringOption,
  "ws-origin": stringOption,
  bet: stringOption,
  "timeout-seconds": stringOption,
  remote: { type: "boolean" } as const,
  launch: { type: "boolean" } as const,
  "allow-http": { type: "boolean" } as const,
  catalog: { type: "boolean" } as const,
  "observe-hand": { type: "boolean" } as const,
  help: { type: "boolean" } as const,
};

const usage = `node --import tsx test/game-server/player-smoke.ts --game holdem|baccarat|dragon-tiger
  [--uid 10001] [--hall http://127.0.0.1:11042]
  [--room-config ID --room-index INDEX --room-id ID --play-mode 0|1|2|3]
  [--catalog] [--observe-hand] [--bet POINTS] [--timeout-seconds 120]
  远程用 --remote --hall URL，进房时另指定 --ws-origin。
  --launch 从 GOGAME_SMOKE_LAUNCH_URL 调用 /api/gen，自动读取游戏、UID 和凭证。
  也可用 --uid 和 GOGAME_SMOKE_TOKEN。--allow-http 只用于旁观或查看场次。
  德州可用 --catalog 列场次，或指定 --room-config 进房旁观，--observe-hand 等一次结算。
  百家/龙虎默认旁观，有 --bet 才向区域 1 下单一次。`;

export function object(value: unknown): Payload {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

export function integer(
  value: unknown,
  field: string,
  minimum = 1,
  maximum = Number.MAX_SAFE_INTEGER,
) {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < minimum ||
    number > maximum
  )
    throw new SmokeError(`${field} 必须是 ${minimum} 至 ${maximum} 的整数`);
  return number;
}

export function endpoint(value: string, protocols: string[], allowQuery = false) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SmokeError("入口地址格式错误");
  }
  if (
    !protocols.includes(url.protocol) ||
    url.username ||
    url.password ||
    (!allowQuery && url.search) ||
    url.hash
  )
    throw new SmokeError("入口协议错误，或地址包含凭证、查询参数或片段");
  return url;
}

export function loopback(url: URL) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

async function redirectLocation(url: URL) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10000) });
  await response.body?.cancel();
  const location = response.headers.get("location");
  assert.ok(
    [301, 302, 303, 307, 308].includes(response.status) && location,
    `启动接口未返回跳转（HTTP ${response.status}）`,
  );
  return new URL(location, url);
}

export async function launchSession(
  value: string,
  hall: URL,
  allowHttp: boolean,
  onStage = (_stage: string) => {},
) {
  const launch = endpoint(value, allowHttp ? ["http:", "https:"] : ["https:"], true);
  const loginFields = new Set(["s", "currencyType", "lang", "account", "symbol"]);
  assert.ok(
    launch.pathname === "/api/gen" &&
      launch.searchParams.getAll("s").length === 1 &&
      launch.searchParams.get("s") === "0" &&
      launch.searchParams.get("account") &&
      launch.searchParams.get("symbol") &&
      [...launch.searchParams.keys()].every((key) => loginFields.has(key)),
    "启动地址仅接受 /api/gen 的 s=0 登录请求",
  );
  onStage("生成启动跳转");
  const channel = await redirectLocation(launch);
  assert.ok(
    channel.origin === launch.origin &&
      channel.pathname === "/channelHandle" &&
      !channel.username &&
      !channel.password &&
      !channel.hash,
    "启动接口返回了其他渠道地址",
  );
  onStage("签发玩家会话");
  const landing = await redirectLocation(channel);
  assert.ok(
    landing.origin === hall.origin && !landing.username && !landing.password && !landing.hash,
    "渠道跳转的大堂与 --hall 不符",
  );
  const path = /^\/(\d+)\/(\d+)\/?$/.exec(landing.pathname);
  assert.ok(path, "启动链接缺少游戏路径");
  const uid = integer(landing.searchParams.get("userId"), "启动链接的 UID");
  const token = landing.searchParams.get("token") || landing.searchParams.get("userToken");
  assert.ok(token, "启动链接缺少登录凭证");
  return { uid, token, roomType: integer(path[2], "启动链接的房型") };
}

export async function hallOperation(
  hall: URL,
  uid: number,
  token: string,
  op: number,
  params: Record<string, string> = {},
) {
  const request = new URL("/api/internal/v1/do", hall);
  request.search = new URLSearchParams({
    op: String(op),
    userId: String(uid),
    token,
    ...params,
  }).toString();
  const response = await fetch(request, { redirect: "error", signal: AbortSignal.timeout(10000) });
  assert.ok(response.ok, `大厅返回 HTTP ${response.status}`);
  const envelope = object(await response.json());
  assert.equal(envelope.msgCode, 200, `大厅 op=${op} 返回失败`);
  return envelope.data;
}

function cards(value: unknown, min: number, max: number) {
  assert.ok(Array.isArray(value) && value.length >= min && value.length <= max, "开牌张数不符");
  return value.map((card) => integer(card, "牌值", 0, 51));
}

function resultOf(body: Payload, roomType: number, playMode: number) {
  const shown = object(body.showdownPokers);
  const hand =
    roomType === 58
      ? { other: cards(shown.other, 2, 3), banker: cards(shown.banker, 2, 3) }
      : { dragon: cards(shown.dragon, 1, 1), tiger: cards(shown.tiger, 1, 1) };
  const expected =
    "other" in hand
      ? baccaratAreas(hand.other!, hand.banker!).areas
      : dragonTigerAreas(hand.dragon![0], hand.tiger![0], playMode).areas;
  assert.ok(Array.isArray(body.winningAreas), "缺少赢区");
  const areas = body.winningAreas.map((area) => integer(area, "赢区"));
  assert.deepEqual(
    areas.toSorted((a, b) => a - b),
    expected.toSorted((a, b) => a - b),
    "牌面与赢区不符",
  );
  return { hand, areas: areas.toSorted((a, b) => a - b) };
}

let stage = "参数校验";
let roomId: number | undefined;
let inning: number | undefined;
let wager = "未提交";

async function main() {
  const { values } = parseArgs({ options });
  if (values.help) {
    console.log(usage);
    return;
  }
  assert.ok(values.game === undefined || Object.hasOwn(games, values.game), "不支持的玩法");
  const remote = values.remote === true;
  const allowHttp = values["allow-http"] === true;
  const amount = values.bet === undefined ? 0 : integer(values.bet, "单笔下注积分");
  assert.ok(!allowHttp || (remote && amount === 0), "--allow-http 只允许远程旁观或查看场次");
  assert.ok(!values.catalog || amount === 0, "查看场次不能同时下注");
  assert.ok(!values.launch || (remote && values.hall), "--launch 需同时指定 --remote 和 --hall");
  const hall = endpoint(
    values.hall ?? "http://127.0.0.1:11042",
    remote && !allowHttp ? ["https:"] : ["http:", "https:"],
  );
  assert.ok(remote || loopback(hall), "远程大厅需显式开启 --remote");
  if (remote) {
    assert.ok(values.launch || values.uid, "远程需指定测试 UID 或使用 --launch");
    assert.ok(
      values.catalog || (values["room-config"] && values["ws-origin"]),
      "远程进房需指定配置号及 WebSocket 来源",
    );
    assert.ok(
      amount === 0 || (values["room-index"] && values["room-id"]),
      "远程下注需锁定桌序和实际房号",
    );
  }
  const pin =
    values["ws-origin"] &&
    endpoint(values["ws-origin"], remote && !allowHttp ? ["wss:"] : ["ws:", "wss:"]);
  assert.ok(!pin || pin.pathname === "/", "--ws-origin 只接受协议、主机及端口");
  const timeout = integer(values["timeout-seconds"] ?? "120", "超时秒数", 15, 300) * 1000;
  const started = Date.now();
  const launchUrl = process.env.GOGAME_SMOKE_LAUNCH_URL;
  assert.ok(!values.launch || launchUrl, "请通过 GOGAME_SMOKE_LAUNCH_URL 提供启动地址");
  const session = values.launch
    ? await launchSession(launchUrl!, hall, allowHttp, (value) => {
        stage = value;
      })
    : undefined;
  const launchGame =
    session &&
    (Object.keys(games) as GameName[]).find((key) => games[key].roomType === session.roomType);
  assert.ok(!session || launchGame, "启动链接对应的游戏暂未接入脚本");
  assert.ok(
    !launchGame || !values.game || launchGame === values.game,
    "启动链接的房型与 --game 不符",
  );
  const name = (values.game as GameName | undefined) ?? launchGame ?? "baccarat";
  const game = games[name];
  assert.ok(name !== "holdem" || amount === 0, "德州当前只支持旁观");
  assert.ok(
    !values["observe-hand"] || (name === "holdem" && !values.catalog),
    "--observe-hand 用于德州进房后旁观",
  );
  const uid = session?.uid ?? integer(values.uid ?? "10001", "UID");
  if (session && values.uid !== undefined)
    assert.equal(integer(values.uid, "UID"), uid, "签发的 UID 与指定账号不符");
  const token = session?.token ?? (process.env.GOGAME_SMOKE_TOKEN || (remote ? "" : "dev"));
  assert.ok(token, "请通过 GOGAME_SMOKE_TOKEN 提供测试账号凭证");
  const playMode = integer(values["play-mode"] ?? "0", "玩法", 0, 3);
  assert.ok(name !== "holdem" || playMode === 0, "德州当前只支持普通场");
  assert.ok(game.roomType !== 59 || playMode !== 2, "龙虎斗不支持玩法 2");
  if (remote || values.catalog) {
    stage = "大厅鉴权";
    const profile = object(await hallOperation(hall, uid, token, 53));
    assert.equal(Number(profile.userId ?? profile.uid), uid, "大厅未确认签发的玩家身份");
  }
  if (values.catalog) {
    stage = "获取场次列表";
    const list = await hallOperation(hall, uid, token, 38, {
      gameType: String(game.catalog),
      roomType: String(game.roomType),
      playMode: String(playMode),
    });
    assert.ok(Array.isArray(list), "大厅未返回场次列表");
    const rooms = list
      .flatMap((group: unknown) => {
        const rows = object(group).roomInfoData;
        return Array.isArray(rows) ? rows.map((row: unknown) => object(row)) : [];
      })
      .filter((row) => Number(row.roomType) === game.roomType && Number(row.playMode) === playMode)
      .map((row) => ({
        config: Number(row.gameRoomConfigId),
        index: Number(row.roomIndex),
        roomId: Number(row.roomId) || undefined,
      }))
      .filter(
        (row) =>
          Number.isSafeInteger(row.config) && row.config > 0 && Number.isSafeInteger(row.index),
      );
    assert.ok(rooms.length > 0, "未找到相符场次");
    console.log(JSON.stringify({ ok: true, game: name, roomType: game.roomType, playMode, rooms }));
    return;
  }

  assert.ok(values["room-config"] || game.config, "请先查看场次并指定 --room-config");
  const config = integer(values["room-config"] ?? game.config, "配置号");
  const index = integer(values["room-index"] ?? game.index, "桌序", 0);
  const expectedRoom =
    values["room-id"] === undefined ? undefined : integer(values["room-id"], "房号");

  stage = "大厅分配";
  const route = object(
    await hallOperation(hall, uid, token, 45, {
      gameType: String(game.roomType),
      roomType: String(game.roomType),
      playMode: String(playMode),
      gameRoomConfigId: String(config),
      roomIndex: String(index),
    }),
  );
  roomId = integer(route.roomId, "大厅返回的房号");
  if (expectedRoom !== undefined) assert.equal(roomId, expectedRoom, "大厅返回了其他房间");
  assert.equal(route.roomType, game.roomType, "大厅返回了其他游戏");
  assert.equal(route.gameRoomConfigId, config, "大厅返回了其他档位");
  if (name === "holdem")
    assert.ok(route.playMode === 0 || route.playMode === 1, "大厅未返回普通德州桌");
  else {
    assert.equal(route.roomIndex, index, "大厅返回了其他桌序");
    assert.equal(route.playMode, playMode, "大厅返回了其他玩法");
  }
  assert.ok(typeof route.domain === "string" && route.domain, "大厅未返回游戏服地址");
  const wsProtocol = pin ? pin.protocol : hall.protocol === "https:" ? "wss:" : "ws:";
  const address = endpoint(
    /^[a-z]+:\/\//i.test(route.domain) ? route.domain : `${wsProtocol}//${route.domain}`,
    remote && !allowHttp ? ["wss:"] : ["ws:", "wss:"],
  );
  assert.ok(
    remote ? address.origin === pin?.origin : loopback(address),
    "游戏服地址不在指定范围内",
  );
  if (pin) assert.equal(address.origin, pin.origin, "大厅返回的 WebSocket 来源不符");

  stage = "连接游戏服";
  const socket = new WebSocket(address, {
    handshakeTimeout: 8000,
    maxPayload: MAX_FRAME_BYTES,
    origin: hall.origin,
  });
  const messages: Message[] = [];
  let currentInning = 0;
  let seq = 0;
  let fault: string | undefined;
  socket.on("error", () => {
    fault = "WebSocket 连接出错";
  });
  socket.on("close", (code) => {
    fault = `WebSocket 已关闭 (${code})`;
  });
  socket.on("message", (raw) => {
    const frame = decodeFrame(raw);
    if (!frame) return;
    const { msgid: id } = frame;
    if (id === PUSH.USER_LOGIN_KICKOUT) fault = "测试账号已被另一连接替换";
    if (id === 9999) fault = "游戏服返回业务错误 (9999)";
    const body = object(frame.payload);
    if (body.roomId !== undefined && Number(body.roomId) !== roomId) return;
    if (!trackedReplies.has(id)) return;
    const receivedInning = Number(body.inning);
    if (roomSnapshots.has(id) && receivedInning > 0) currentInning = receivedInning;
    messages.push({
      id,
      body,
      seq: ++seq,
      inning: receivedInning > 0 ? receivedInning : currentInning,
      at: Date.now(),
    });
    if (messages.length > 512) messages.shift();
  });

  async function waitFor<T>(read: () => T | undefined, limit = timeout): Promise<T> {
    const deadline = Math.min(started + timeout, Date.now() + limit);
    while (Date.now() < deadline) {
      if (fault) throw new SmokeError(fault);
      const value = read();
      if (value !== undefined) return value;
      await sleep(50);
    }
    throw new SmokeError("等待服务端响应超时");
  }

  const send = (id: number, body?: Payload) => socket.send(encodeFrame(id, body));
  async function exchange(id: number, body: Payload, reply: number) {
    const cursor = seq;
    send(id, body);
    return (
      await waitFor(() => messages.find((msg) => msg.seq > cursor && msg.id === reply), 10000)
    ).body;
  }

  const target = { roomId, roomType: game.roomType };
  const heartbeat = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) send(SEND.ROOM_PING);
  }, 10000);
  let entered = false;
  try {
    await waitFor(() => (socket.readyState === WebSocket.OPEN ? true : undefined), 8000);
    stage = "登录游戏服";
    const login = await exchange(
      SEND.ROOM_LOGIN,
      {
        ...target,
        userId: uid,
        userToken: token,
        openId: String(uid),
        ...(name === "holdem" && { isOb: true }),
      },
      PUSH.ROOM_LOGIN,
    );
    assert.equal(login.opType, 0, "游戏服登录失败");
    stage = "进入房间";
    const beforeJoin = seq;
    const room = await exchange(
      SEND.SEND_JOIN_ROOM,
      { ...target, ...(name === "holdem" && { isOb: true }) },
      PUSH.ROOM_TYPE_RESULT,
    );
    assert.equal(room.roomType, game.roomType, "游戏服房型不匹配");
    if (name === "holdem") {
      entered = true;
      stage = "获取德州旁观快照";
      const snapshot = await waitFor(
        () => messages.find((msg) => msg.seq > beforeJoin && msg.id === PUSH.ROOM_INFO),
        10000,
      );
      const roomPlayers =
        snapshot.body.members ?? snapshot.body.players ?? snapshot.body.playerList;
      let observed = "已进房旁观";
      if (values["observe-hand"]) {
        stage = "等待德州公开结算";
        const settled = await waitFor(() =>
          messages.find((msg) => msg.seq > snapshot.seq && msg.id === PUSH.DZPK_INNING_RESULT_PUSH),
        );
        const id = Number(settled.body.currentInning ?? settled.body.inning);
        if (Number.isSafeInteger(id) && id > 0) inning = id;
        observed = "已收到公开结算";
      }
      console.log(
        JSON.stringify({
          ok: true,
          game: name,
          roomId,
          inning,
          config,
          index: route.roomIndex,
          playMode: route.playMode,
          observed,
          ...(Array.isArray(roomPlayers) && { playerRows: roomPlayers.length }),
          wager,
          elapsedMs: Date.now() - started,
        }),
      );
      return;
    }
    const entry = await exchange(SEND.ENTER, target, PUSH.ENTER_RESPONSE);
    assert.equal(entry.roomId, roomId, "游戏服房号不匹配");
    entered = true;
    const before = integer(entry.points, "入房余额", 0);
    if (amount > 0) assert.equal(Object.keys(object(entry.ownBets)).length, 0, "已有未结下注");

    stage = "等待可下注局";
    const open = await waitFor(() => {
      const state = messages.findLast(
        (msg) => msg.id === PUSH.GAME_STATE || msg.id === PUSH.ENTER_RESPONSE,
      );
      return state?.body.state === 2 &&
        state.inning > 0 &&
        Number(state.body.countDown) - (Date.now() - state.at) >= 4000
        ? state
        : undefined;
    });
    inning = open.inning;
    const cursor = seq;
    let price: number | undefined;
    if (amount > 0) {
      stage = "确认下注";
      assert.ok(before >= amount, "测试账号余额不足");
      const odds = object(object(open.body.areaOdds)[betArea]).oddsList;
      assert.ok(Array.isArray(odds), "下注窗口未公布区域赔率");
      price = integer(odds[0], "下注区净赔率", 0);
      wager = "已发送，待核验";
      const bet = await exchange(
        SEND.BET,
        { ...target, params: [{ areaId: betArea, total: amount }] },
        PUSH.BET_RESPONSE,
      );
      if (bet.code !== 0) wager = "服务端拒绝";
      assert.equal(bet.code, 0, "下注未受理");
      wager = "已受理，待结算";
      assert.ok(
        Array.isArray(bet.myBets) &&
          bet.myBets.some(
            (item: unknown) => object(item).areaId === betArea && object(item).total === amount,
          ),
        "下注回执明细不符",
      );
      assert.equal(bet.points, before - amount, "下注扣款不符");
    }

    stage = "核对公开开奖";
    const showdown = (personal: boolean) =>
      waitFor(() =>
        messages.find(
          (msg) =>
            msg.seq > cursor &&
            msg.inning === inning &&
            msg.id === PUSH.SHOWDOWN_POKERS &&
            Object.hasOwn(object(msg.body.areaWinningScores), betArea) === personal,
        ),
      );
    const shown = await showdown(false);
    const result = resultOf(shown.body, game.roomType, playMode);
    let net: number | undefined;
    let after: number | undefined;
    if (price !== undefined) {
      stage = "核对个人结算";
      const settled = await showdown(true);
      assert.ok(settled.seq > shown.seq, "个人结算早于公开开奖");
      assert.deepEqual(
        resultOf(settled.body, game.roomType, playMode),
        result,
        "公开开奖与个人结算不一致",
      );
      net = integer(settled.body.realScore, "本局净额", -amount);
      after = integer(settled.body.points, "结算后余额", 0);
      const expectedNet = result.areas.includes(3)
        ? game.roomType === 58
          ? 0
          : Math.floor(amount / 2) - amount
        : result.areas.includes(betArea)
          ? Number((BigInt(amount) * BigInt(price)) / 100n)
          : -amount;
      assert.equal(net, expectedNet, "结算净额与牌面及下注时赔率不符");
      assert.equal(object(settled.body.areaWinningScores)[betArea], net, "下注区净额不符");
      assert.equal(after, before + net, "余额与本局净额不符");
      wager = "客户端结算已核对";
    }
    console.log(
      JSON.stringify({
        ok: true,
        game: name,
        roomId,
        inning,
        wager,
        amount,
        winningAreas: result.areas,
        ...(amount > 0 && { before, after, net }),
        elapsedMs: Date.now() - started,
      }),
    );
  } finally {
    clearInterval(heartbeat);
    if (socket.readyState === WebSocket.OPEN) {
      if (entered) send(name === "holdem" ? SEND.SEND_LEVEL_OUT : SEND.EXIT, target);
      socket.close();
      const closeTimer = setTimeout(() => socket.terminate(), 1500);
      closeTimer.unref();
      socket.once("close", () => clearTimeout(closeTimer));
    } else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
  }
}

if (import.meta.main)
  try {
    await main();
  } catch (error) {
    // Fetch/JSON errors can contain request data. Expose diagnostics without headers or raw messages.
    const reason =
      error instanceof assert.AssertionError || error instanceof SmokeError
        ? String(error.message).split("\n")[0]
        : "请求失败或参数无效";
    console.error(JSON.stringify({ ok: false, stage, roomId, inning, wager, reason }));
    process.exitCode = 1;
  }
