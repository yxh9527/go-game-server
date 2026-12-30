import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Application } from "express";
import {
  mountWeb,
  publicWsHost,
  publicHundredWsHost,
  publicGameServerForRoom,
  gameServerNodeForMatch,
  withLoginQuery,
  adaptClientOrigin,
} from "../../hall/src/web";
import { adaptRoomListRefresh } from "../../hall/src/room-list-refresh";
import {
  adaptHallIframeStartup,
  adaptHallVerification,
  adaptHallReplayRoundId,
  adaptHallHoldemInsurance,
  adaptHallUserCenterRoomInstance,
  mountHallAssets,
} from "../../shared/hall-assets";
import { cutDeck, makeDeck } from "../../game-server/src/core/cards/deck";
import { beginFairHand, fairCodeDetail, finishFairHand } from "../../game-server/src/core/fair/fair-code";
import { runInNewContext } from "node:vm";
import { projectUserCenter } from "../../shared/user-center";
import type { HallWebRequest, HallWebRuntime, HallWebDevelopmentPatch } from "../../hall/src/types";
import * as developmentPatch from "../../cache/hall/dev-patch";
import type { ServiceConfig } from "../../shared/types";

async function listen(t: TestContext, currentApp: () => Application) {
  const server = http.createServer((req, res) => currentApp()(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return (url: string, host = "lobby.example", etag?: string) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        http
          .get(
            {
              host: "127.0.0.1",
              port: (server.address() as AddressInfo).port,
              path: url,
              headers: { host, ...(etag ? { "If-None-Match": etag } : {}) },
            },
            (res) => {
              let body = "";
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => (body += chunk));
              res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
            },
          )
          .on("error", reject);
      },
    );
}

test("hall web contracts retain concrete address results, minimal host inputs and unknown parsed query values", () => {
  const patch: HallWebDevelopmentPatch = developmentPatch;
  assert.equal(typeof patch.HALL_DEV_PATCH, "string");
  const config: ServiceConfig = {
    game_server: "internal:11041",
    public: {
      game_ws_url: "wss://game.example:8443/socket",
      hundred_ws_url: "wss://game.example:8443/hundred",
    },
  };
  const address: string = publicWsHost({ headers: { host: 42 } }, config, "prod");
  assert.equal(address, "game.example:8443/socket");
  assert.equal(publicHundredWsHost(null, config, "dev"), "game.example:8443/hundred");
  assert.equal(config.game_server, "internal:11041");
  const owner = gameServerNodeForMatch(config, "7", "9");
  assert.equal(
    publicGameServerForRoom(config, { roomType: 19, roomId: 700000 }),
    "game.example:8443/socket",
  );
  assert.equal(gameServerNodeForMatch(config, 7, 9, owner.id).id, owner.id);
  assert.throws(() => gameServerNodeForMatch(config, 7, 9, "missing-owner"), { status: 503 });
  const verify = (request: HallWebRequest) => {
    // @ts-expect-error Parsed query values have not been validated as strings.
    const token: string = request.query.token;
    // @ts-expect-error HTML mounting requires the original service configuration.
    const runtime: HallWebRuntime = {};
    // @ts-expect-error Resource adaptation requires source text.
    adaptClientOrigin({}, "http://client.example");
    void token;
    void runtime;
  };
  void verify;
});

test("actual typed hall routes preserve duplicate-query coercion, issued tokens and fallback routes without redirect loops", async (t) => {
  const app = express();
  mountWeb(app, { config: { public: { hall_url: "http://one.example:11042" } } });
  const get = await listen(t, () => app);
  const query = "userId=42&token=issued%2Bvalue&userToken=old&note=a&note=b";
  const redirected = await get("/game?" + query);
  assert.equal(redirected.status, 302);
  const target = new URL(redirected.headers.location!, "http://one.example:11042");
  assert.equal(target.pathname, "/21/0");
  assert.equal(target.searchParams.get("note"), "a,b");
  assert.equal(target.searchParams.get("userToken"), "issued+value");
  assert.equal(target.searchParams.get("openId"), "42");
  const served = await get(target.pathname + target.search);
  assert.equal(served.status, 200);
  assert.equal(served.headers["cache-control"], "no-store");
  const versioned = await get("/2.0.1279/21/0?" + query);
  assert.equal(versioned.status, 302);
  const versionTarget = new URL(versioned.headers.location!, "http://one.example");
  assert.equal(versionTarget.searchParams.get("v"), "2.0.1279");
  assert.equal((await get(versionTarget.pathname + versionTarget.search)).status, 200);
  assert.equal((await get("/not-a-version/game")).status, 404);
  assert.equal((await get("/assets/not-a-hall")).status, 404);
  const data = await get("/_next/data/build/game.json");
  assert.equal(data.status, 200);
  assert.deepEqual(JSON.parse(data.body), { pageProps: {}, __N_SSG: true });
});

test("direct game links keep the catalogue path and supply the room selection to the hall", async (t) => {
  const app = express();
  await mountWeb(app, { config: { public: { hall_url: "http://one.example:11042" } } });
  const get = await listen(t, () => app);
  const token = "SESSION@issued+/=&";
  const query = new URLSearchParams({
    userId: "42",
    userToken: token,
    openId: "42",
    isOb: "false",
    v: "2.0.1279",
  });
  for (const [gameType, roomType] of [
    [30, 30],
    [26, 30],
    [19, 101],
    [1002, 51],
  ]) {
    const direct = await get(`/${gameType}/${roomType}/?${query}`);
    assert.equal(direct.status, 200);
    assert.equal(direct.headers["cache-control"], "no-store");
    assert.match(direct.body, /<div id="__next"><\/div>/);
    const nextData = direct.body.match(/<script id="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/);
    assert.ok(nextData);
    const data = JSON.parse(nextData[1]!);
    assert.deepEqual(data.query, { gameType: String(gameType), subGameType: String(roomType) });
    assert.deepEqual(data.props.pageProps, {
      initialGameType: gameType,
      initialSubGameType: roomType,
      launchRoomType: roomType,
    });
  }

  query.set("token", token);
  query.set("userToken", "dev");
  const redirect = await get("/26/30/?" + query);
  assert.equal(redirect.status, 302);
  const location = new URL(redirect.headers.location!, "http://one.example:11042");
  assert.equal(location.pathname, "/26/30/");
  assert.equal(location.searchParams.get("userToken"), token);
  assert.equal((await get(location.pathname + location.search)).status, 200);
});

test("independent hall apps adapt refreshed assets for their own iframe origins", async (t) => {
  const chunks = new URL("../../static/hall/_next/static/chunks/", import.meta.url),
    pages = new URL("pages/", chunks);
  const pageName = fs.readdirSync(pages).find((name) => /^_app[-.].*\.js$/.test(name))!,
    chunkName = fs.readdirSync(chunks).find((name) => /^3599-[a-f0-9]+\.js$/.test(name))!;
  const pageFile = fileURLToPath(new URL(pageName, pages)),
    chunkFile = fileURLToPath(new URL(chunkName, chunks));
  const read = fs.readFileSync,
    stat = fs.statSync;
  let changed = false;
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof read>) => {
    const original = read(...args);
    return changed && typeof original === "string"
      ? (args[0] === pageFile
          ? "/* changed asset */\n"
          : args[0] === chunkFile
            ? "/* changed list */\n"
            : "") + original
      : original;
  });
  t.mock.method(fs, "statSync", (...args: Parameters<typeof stat>) => {
    const original = stat(...args);
    if (changed && original && (args[0] === pageFile || args[0] === chunkFile)) {
      original.mtimeMs =
        typeof original.mtimeMs === "bigint" ? original.mtimeMs + 1n : original.mtimeMs + 1;
    }
    return original;
  });
  const config = (origin: string): HallWebRuntime => ({
    config: { public: { hall_url: "http://hall.example", client_url: origin } },
  });
  const first = express();
  let app = first,
    release!: () => void,
    started!: () => void,
    released = false;
  const pendingStarted = new Promise<void>((resolve) => (started = resolve));
  const resume = () => {
    if (!released) {
      released = true;
      release();
    }
  };
  first.use((req, _res, next) => {
    if (req.query.hold === "yes") {
      release = next;
      started();
    } else next();
  });
  mountWeb(first, config("http://old.example:4000"));
  const get = await listen(t, () => app),
    url = "/_next/static/chunks/pages/" + pageName;
  const before = await get(url);
  assert.ok(before.body.includes(JSON.stringify("http://old.example:4000")));
  assert.equal(before.headers["cache-control"], "private, no-cache");
  assert.ok(before.headers.etag);
  const unchanged = await get(url, undefined, before.headers.etag);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, "");
  const pending = get(url + "?hold=yes");
  await pendingStarted;
  try {
    const second = express();
    mountWeb(second, config("http://new.example:4001"));
    app = second;
    const current = await get(url, undefined, before.headers.etag);
    assert.equal(current.status, 200);
    assert.notEqual(current.headers.etag, before.headers.etag);
    assert.ok(current.body.includes(JSON.stringify("http://new.example:4001")));
    changed = true;
    assert.match((await get(url)).body, /changed asset/);
    const list = await get("/_next/static/chunks/" + chunkName);
    assert.match(list.body, /changed list/);
    assert.equal(list.body, "/* changed list */\n" + adaptRoomListRefresh(read(chunkFile, "utf8")));
    resume();
    const original = await pending;
    assert.match(original.body, /changed asset/);
    assert.ok(original.body.includes(JSON.stringify("http://old.example:4000")));
    assert.doesNotMatch(original.body, /new\.example/);
    assert.equal(original.status, 200);
  } finally {
    resume();
    await pending;
  }
});

test("hall serves the early iframe handshake and separates bootstrap from game response timeout", async (t) => {
  const app = express();
  const staticRoot = fileURLToPath(new URL("../../static/", import.meta.url));
  mountHallAssets(app, staticRoot, "http://client.example:4000");
  const pages = new URL("../../static/hall/_next/static/chunks/pages/", import.meta.url);
  const pageName = fs.readdirSync(pages).find((name) => /^_app[-.].*\.js$/.test(name))!;
  const get = await listen(t, () => app);
  const response = await get("/_next/static/chunks/pages/" + pageName);
  assert.equal(response.status, 200);
  assert.match(response.body, /"webHallReady"===[al]\.type/);
  assert.match(response.body, /"webHallClientReady"===[al]\.type/);
  assert.match(response.body, /n\.origin!==b|t\.origin!==e/);
  if (response.body.includes('if(!y){_=n,(0,d.i_)();return}')) {
    assert.match(response.body, /y\.postMessage\(n,x\),_=null,\(0,d\.i_\)\(\)/);
    assert.match(response.body, /,9e4\)\}/);
    const start = response.body.indexOf('if("webHallReady"===l.type||');
    const end = response.body.indexOf('if(12===Number(l.location))', start);
    assert.ok(start >= 0 && end > start);
    const sent: unknown[] = [];
    let timerStarts = 0;
    const receive = runInNewContext(
      "(function(source){let y,x,_={roomId:42},n={current:{src:'https://client.example/game'}};" +
      "return function(t,l){" +
      response.body.slice(start, end) +
      "}})",
      {
        URL,
        window: { location: { origin: "https://hall.example" } },
        C: (entry: unknown) => entry,
        k() {},
        d: { i_() { timerStarts++; } },
      },
    )();
    const source = { postMessage: (message: unknown, origin: string) => sent.push({ message, origin }) };
    receive({ source, origin: "https://other.example" }, { type: "webHallReady" });
    assert.equal(sent.length, 0);
    receive({ source, origin: "https://client.example" }, { type: "webHallReady" });
    receive({ source, origin: "https://client.example" }, { type: "webHallReady" });
    assert.equal(timerStarts, 1);
    assert.equal(JSON.stringify(sent), JSON.stringify([
      { message: { type: "openGame", value: { roomId: 42 } }, origin: "https://client.example" },
    ]));
  } else {
    assert.match(response.body, /\(0,s\.i_\)\(6e4\)/);
    assert.match(response.body, /window\.__gogameClientReady\?3e4:6e4/);
  }
});

test("the served hall review uses the selected casino blackjack hand for display and copy", async (t) => {
  const app = express();
  const staticRoot = fileURLToPath(new URL("../../static/", import.meta.url));
  mountHallAssets(app, staticRoot);
  const name = "_app-9d788248a22e346a.js";
  const original = fs.readFileSync(new URL("../../static/hall/_next/static/chunks/pages/" + name, import.meta.url), "utf8");
  const get = await listen(t, () => app);
  const { body, status } = await get("/_next/static/chunks/pages/" + name);
  assert.equal(status, 200);
  assert.equal(body, adaptHallUserCenterRoomInstance(adaptHallReplayRoundId(adaptHallHoldemInsurance(original))));
  const start = body.indexOf("ew=(function roundLabel(");
  const end = body.indexOf(",eT=Number", start);
  assert.ok(start >= 0 && end > start);
  const render = runInNewContext("(function(ep,i){let " + body.slice(start, end) + ";return ew})");
  const room = { gameRoomId: 704864 };
  assert.equal(render({ ...room, currInning: 4, playMode: 1 }, room), "7048644");
  assert.equal(render({ ...room, currInning: 12, playMode: 1 }, room), "70486412");
  assert.equal(render({ ...room, currInning: 12, innerEndTime: 1798453993987, publicRoundId: "7048640" }, room), "7048640");
  assert.equal(render({ ...room, currInning: 12, endTime: 1798453994, publicRoundId: "70486499999999" }, room), "70486499999999");
  assert.match(body, /\(0,eB\.lW\)\(String\(ew\)\)/);
  assert.equal(adaptHallReplayRoundId(body), body);
});

test("player center Texas review renders the pot, premiums, owner quote and signed insurance result", async (t) => {
  const app = express();
  mountHallAssets(app, fileURLToPath(new URL("../../static/", import.meta.url)));
  const get = await listen(t, () => app);
  const { body } = await get("/_next/static/chunks/pages/_app-9d788248a22e346a.js");
  assert.equal(adaptHallHoldemInsurance(body), body);
  const start = body.indexOf("let w=e=>{var n,t,a;let{row:o,roomType:i}"),
    end = body.indexOf("};var T=t(1797)", start);
  assert.ok(start >= 0 && end > start);
  const jsx = (_tag: string, props: { children: unknown }) => props.children;
  const render = runInNewContext("(" + body.slice(start + 6, end + 1) + ")", {
    r: { jsx, jsxs: jsx }, c: { N3: () => ({ userId: 10 }) }, f: () => ({}), u: () => ({}),
    l: { useMemo: (fn: () => unknown) => fn(), useState: () => [], useEffect() {} },
    s: { Nq() {}, Td() {} },
    j: { Hz: (list: unknown[]) => list, UY() {}, _e: () => ({}), Lg: () => [], gS: () => [],
      C5() {}, LX() {}, ci() {}, B5() {}, Dd: [], hB() {}, _Q() {}, Ov: (n: number) => n / 100 },
  });
  const header = body.slice(body.indexOf("eT=Number(null==ep?void 0:ep.pot)"), body.indexOf(",eS=(0,s.N2)(eI)"));
  const totals = runInNewContext("(ep=>{let " + header + ";return [eT,eI]})");
  const account = { userId: 10, agentId: 7, currency: "CNY" };
  const record = {
    ...account, roomType: 19, roomId: 700000, inning: 12, endedAt: 12, net: 140,
    detail: { replay: { pot: 212 }, insurePot: 53, firstGameList: [
      { uid: 10, insuranceBet: 18, insuranceProfit: 108 },
      { uid: 11, insuranceBet: 27, insuranceProfit: -27 },
      { uid: 12, insuranceBet: 0, insuranceProfit: 0 },
    ] },
  };
  const query = { ...account, page: 1, size: 20, startTime: 0, endTime: 30 };
  const source = { records: [record] };
  const row = projectUserCenter(source, { ...query, kind: "hands" }).infoList[0];
  assert.deepEqual(row, projectUserCenter(source, { ...query, kind: "round" }));
  assert.deepEqual(Array.from(totals(row)), [212, 45]);
  const [players] = render({ row, roomType: 19 });
  assert.equal(players[0].at(-1).flat().join(""), "保险池:0.53投保额:0.18赔付额:1.08");
  assert.equal(players[1].at(-1).flat().join(""), "投保额:0.27赔付额:-0.27");
  assert.equal(players[2].at(-1), null);
  const legacy = { ...row, insurePot: undefined };
  assert.equal(render({ row: legacy })[0][0].at(-1).flat().join(""), "投保额:0.18赔付额:1.08");
});

test("served verification grid starts after the cut and wraps without reordering proof or seats", async (t) => {
  const app = express();
  mountHallAssets(app, fileURLToPath(new URL("../../static/", import.meta.url)));
  const get = await listen(t, () => app);
  const { body, status } = await get("/_next/static/chunks/8832-15905db1bdca99fd.js");
  assert.equal(status, 200);
  assert.equal(adaptHallVerification(body), body);
  const helpers = body.slice(
    body.indexOf('let g="/l01/img/majiang/hold_v_1.png"'),
    body.indexOf("var R=t(4103)"),
  );
  const view = body.slice(
    body.indexOf("o=function(e,n){var t,i,s,l,a,o,d,p;") + 2,
    body.indexOf('(t,s,a),d="brmj"'),
  );
  const render = runInNewContext("(()=>{" + helpers + ";return " + view + "})()", {
    c: { CL: () => "back", rV: () => "stop" },
    r: { N3: () => ({ userId: 1 }) },
  });
  const players = Array.from({ length: 5 }, (_, pos) => ({ pos, uid: pos + 1 }));
  const street = [null, "flop", "flop", "flop", null, "turn", null, "river"] as const;
  for (let cut = 0; cut < 52; cut++) {
    const hand = { ...cutDeck(makeDeck(), cut), board: [11, 12, 13, 15, 17] };
    hand.board = hand.board.map((index) => hand.deck[index]);
    const table = { roomType: 19, roomId: 700000, currentInning: 2, hand };
    beginFairHand({ broadcast() {} }, table, players, 2, street);
    finishFairHand(
      table,
      players.slice(0, 4).map(({ uid, pos }) => ({
        uid,
        showCards: hand.deck.slice(pos * 2, pos * 2 + 2),
      })),
    );
    const proof = fairCodeDetail(table, 1, 2)!;
    const original = structuredClone(proof);
    const grid = render(proof, 19);
    assert.equal(grid.cards.length, 52);
    assert.equal(
      grid.cards.findIndex((card: { cut?: boolean }) => card.cut),
      cut - 1,
    );
    for (const [i, entry] of proof.pokerList.entries()) {
      const card = grid.cards[(cut + i) % 52];
      assert.equal(card.encryptedStr, entry.encryptedStr);
      assert.equal(card.secretKey, entry.secretKey);
      assert.equal(card.cardNo, i + 1);
      assert.equal(card.back, !entry.secretKey);
    }
    assert.equal(grid.cards[cut].num, "1");
    assert.equal(grid.cards[(cut + 10) % 52].back, true);
    assert.equal(grid.cards[(cut + 15) % 52].title, "turn");
    assert.equal(grid.cards[(cut + 17) % 52].title, "river");
    const icon = (id: number) => "/l01/img/cards/small/" + id + ".webp";
    assert.deepEqual(Array.from(grid.seats[0].cards), hand.deck.slice(0, 2).map(icon));
    assert.deepEqual(Array.from(grid.board), hand.board.map(icon));
    assert.deepEqual(proof, original);
  }

  // The shoe stop is a display-only separator. Blackjack stores only the
  // remaining cards, so the first card of a later hand follows consumed backs.
  for (const [type, size, consumed, stop, cut] of [
    [58, 416, 0, 326, 7],
    [60, 312, 0, 262, 90],
    [31, 312, 40, 262, 290],
    [31, 312, 240, 262, 57],
  ]) {
    const remaining = size - consumed;
    const data = {
      currentInning: 2,
      roomConfig: JSON.stringify({ cutCardIndex: cut }),
      pokerList: Array.from({ length: remaining }, (_, i) => ({
        pokerInfo: JSON.stringify({ position: i + 1, index: -1, cutPos: stop - consumed }),
        encryptedStr: String(i),
      })),
    };
    const grid = render(data, type);
    const physical = grid.cards.filter((card: { src: string }) => card.src !== "stop");
    assert.equal(physical.length, size);
    assert.equal(physical[cut - 1].cut, true);
    for (let i = 0; i < remaining; i++) {
      assert.equal(physical[(cut + consumed + i) % size].encryptedStr, String(i));
    }
  }
});

test("player center room summary separates my insurance net from the cumulative table pool", async (t) => {
  const app = express();
  mountHallAssets(app, fileURLToPath(new URL("../../static/", import.meta.url)));
  const get = await listen(t, () => app);
  const { body } = await get("/_next/static/chunks/2795-4cbfd48a9ac71266.js");
  const start = body.indexOf("let f=e=>{var n,r,l,a,i,c,d,o,u,m;let{item:h,gameType:j"),
    end = body.indexOf("};var y=r(8399)", start);
  assert.ok(start >= 0 && end > start);
  const jsx = (_tag: unknown, props: { children?: unknown }) => props.children;
  const coins = (amount: number) => Number(amount || 0) / 100;
  const render = runInNewContext("(" + body.slice(start + 6, end + 1) + ")", {
    s: { jsx, jsxs: jsx }, p: {}, N: () => ({}), t: { useMemo: (fn: () => unknown) => fn() },
    v: { gI: () => true, ZV() {}, N2: coins, qO: coins, Td() {}, ms() {}, Kx() {}, Pc: () => true,
      rM() {}, H7() {}, YP() {}, N_:(item) => coins(item.bigBlind), MU() {}, Wx() {},
      fO() {}, De() {}, OU: coins },
  });
  const account = { userId: 10, agentId: 7, currency: "CNY" };
  const records = Array.from({ length: 6 }, (_, index) => ({
    ...account, roomType: 19, roomId: 700000, inning: index + 1, endedAt: index + 1, net: 0,
    room: { insuranceProfit: 999, roomResults: [] },
    detail: { firstGameList: [
      { uid: 10, insuranceBet: [18, 27][index] || 0, insuranceProfit: [108, -27][index] || 0 },
      { uid: 11, insuranceBet: index === 1 ? 12 : 0, insuranceProfit: index === 1 ? -12 : 0 },
    ] },
  }));
  const query = { ...account, kind: "battles" as const, roomType: 19, page: 1, size: 20, startTime: 0, endTime: 10 };
  const [item] = projectUserCenter({ records }, query).infoList;
  assert.equal(item.totalHands, 6);
  const text = render({ item }).flat(Infinity).join("");
  assert.match(text, /保险盈利:0\.81/);
  assert.match(text, /保险池:\+0\.57/);
  const aggregate = { totalHands: 6, ownInsuranceProfit: -27, totalInsurance: 57 };
  const latest = { ...records[5], aggregate, room: { ...records[5].room, totalInsurance: 57 } };
  const [grouped] = projectUserCenter({ records: [latest], paged: true }, query).infoList;
  const groupedText = render({ item: grouped }).flat(Infinity).join("");
  assert.match(groupedText, /保险盈利:-0\.27/);
  assert.match(groupedText, /保险池:\+0\.57/);
  const missing = {
    ...account, roomType: 19, roomId: 700000, inning: 1, endedAt: 5, net: -901, takeIn: 2500,
    roomInstanceId: "fc7f8875-cc24-46c9-b4ba-e1f55bd3eb3a",
    aggregate: { totalHands: 1, totalInsurance: 111, ownInsuranceProfit: -111, roomSummaryPending: true },
  };
  const [pending] = projectUserCenter({ records: [missing] }, query).infoList;
  const pendingText = render({ item: pending }).flat(Infinity).join("");
  assert.match(pendingText, /暂未获取本桌排名/);
  assert.match(pendingText, /最大底池:—/);
  assert.match(pendingText, /保险盈利:-1\.11/);
  assert.match(pendingText, /保险池:\+1\.11/);
  const roomSummary = {
    smallBlind: 10, bigBlind: 20, maxBottomPool: 2032, totalTakeIn: 14500,
    roomResults: [
      { uid: 10, userInfo: { name: "cc7746" }, score: -901, takeIn: 2500 },
      { uid: 90000001, userInfo: { name: "Bot1" }, score: 790, takeIn: 12000 },
    ],
  };
  const [recovered] = projectUserCenter({ records: [{ ...missing, detail: { roomSummary } }] }, query).infoList;
  const recoveredText = render({ item: recovered }).flat(Infinity).join("");
  assert.match(recoveredText, /最大底池:20\.32/);
  assert.match(recoveredText, /总带入:145/);
  assert.match(recoveredText, /Bot1/);
  assert.match(recoveredText, /cc7746/);
  assert.doesNotMatch(recoveredText, /暂未获取本桌排名/);
});

test("served hand list displays and copies the stored public ID while keeping the desk ordinal", async (t) => {
  const app = express();
  mountWeb(app, { config: { public: { hall_url: "http://one.example:11042" } } });
  const get = await listen(t, () => app);
  const html = await get("/21/0?userId=12&openId=12&userToken=fixture&v=2.0.1279");
  const loaderPath = html.body.match(/src="(\/_next\/static\/chunks\/webpack-[a-f0-9]+\.js\?v=hand-id-\d+)"/)?.[1];
  const manifestPath = html.body.match(/src="(\/_next\/static\/[\w-]+\/_buildManifest\.js\?v=hand-id-\d+)"/)?.[1];
  assert.ok(loaderPath);
  assert.ok(manifestPath);
  const loader = await get(loaderPath);
  const chunkPath = loader.body.match(/static\/chunks\/2795[-.][a-f0-9]+\.hand-id-\d+\.js/)?.[0];
  assert.ok(chunkPath);
  assert.ok((await get(manifestPath)).body.includes(chunkPath));
  const { status, body, headers } = await get("/_next/" + chunkPath);
  assert.equal(status, 200);
  assert.equal(headers["cache-control"], "private, no-cache");
  assert.equal(adaptHallReplayRoundId(body), body);
  assert.doesNotMatch(body, /e\.gameRoomId,"-",e\.currInning/);
  const start = body.indexOf("x.map((e,r)=>{let l=(function roundLabel(");
  const end = body.indexOf("})}),B&&x.length?", start);
  assert.ok(start >= 0 && end > start);
  const jsx = (_tag: unknown, props: unknown) => props;
  let copied = "";
  const render = runInNewContext("(" + body.slice(start + "x.map(".length, end + 1) + ")", {
    s: { jsx, jsxs: jsx }, p: {}, en: () => ({}), i: 19, e5: new Set([19]), n: {}, eW: {},
    v: { YP: (ms: number) => new Date(ms), Jc: () => "" },
    window: { $audio() {} }, h: { lW: (id: string) => { copied = id; } },
  });
  const account = { userId: 10, agentId: 7, currency: "CNY" };
  const hand = { ...account, roomType: 19, roomId: 700000, net: 0 };
  const { infoList } = projectUserCenter({ records: [
    { ...hand, inning: 25, endedAt: 25, publicRoundId: "7000008731" },
    { ...hand, inning: 24, endedAt: 24, publicRoundId: "7000000" },
    { ...hand, inning: 23, endedAt: 23 },
  ] }, { ...account, kind: "hands", page: 1, size: 20, startTime: 0, endTime: 30, sortDesc: true });
  for (const [index, id] of ["7000008731", "7000000", "70000023"].entries()) {
    const [header, summary] = render(infoList[index], index).children;
    assert.equal(header.children[1].children.join(""), "第" + (25 - index) + "手");
    const [label, value, copy] = summary.children[0].children;
    assert.equal(label + value, "小局ID: " + id);
    copy.onClick({ stopPropagation() {} });
    assert.equal(copied, id);
  }
  const [first] = projectUserCenter({ records: [{
    ...hand, roomInstanceId: "0ee4a8fd-2098-4c56-8612-7f6da6a994e6",
    inning: 1, endedAt: 1798600978318, net: -639,
    publicRoundId: "700000123", detail: { currInning: 1, replay: { pot: 1278 } },
  }] }, { ...account, kind: "hands", page: 1, size: 20, startTime: 1798600916211, endTime: 1798600978324 }).infoList;
  const [header, summary] = render(first, 0).children;
  assert.equal(header.children[1].children.join(""), "第1手");
  const [label, value, copy] = summary.children[0].children;
  assert.equal(label + value, "小局ID: 700000123");
  copy.onClick({ stopPropagation() {} });
  assert.equal(copied, "700000123");
  assert.equal(first.currInning, 1);
  assert.equal(first.pot, 1278);
});

test("all three served op=52 callers forward the selected room instance to the request helper", async (t) => {
  const app = express();
  mountHallAssets(app, fileURLToPath(new URL("../../static/", import.meta.url)));
  const get = await listen(t, () => app);
  const chunks = new URL("../../static/hall/_next/static/chunks/", import.meta.url);
  async function script(prefix: string) {
    const directory = prefix === "_app" ? "pages/" : "";
    const name = fs.readdirSync(new URL(directory || ".", chunks)).find(file => file.startsWith(prefix + "-") && file.endsWith(".js"))!;
    const response = await get("/_next/static/chunks/" + directory + name);
    assert.equal(response.status, 200);
    assert.equal(adaptHallUserCenterRoomInstance(response.body), response.body);
    return response.body;
  }
  const [main, room, hundred] = await Promise.all([script("_app"), script("2795"), script("3835")]);
  // Execute the shipped helper exports, stubbing only the network transport.
  const start = main.indexOf("1474:(e,n,t)=>") + "1474:".length;
  const end = main.indexOf(",1523:(e,n,t)=>", start);
  assert.ok(start > 5 && end > start);
  const api = {};
  const transport = Object.assign(
    () => ({ j6: async (data: unknown, options: unknown) => ({ msgCode: 200, data: { data, options } }) }),
    { d: (target: object, exports: Record<string, () => unknown>) => {
      for (const [name, getter] of Object.entries(exports)) Object.defineProperty(target, name, { get: getter });
    } },
  );
  runInNewContext("(" + main.slice(start, end) + ")")({}, api, transport);
  const instances = ["42e215ef-0b78-4a36-9cdf-0f23b1427c86", "e16ea9b5-d56e-454d-9049-6553d341b443"];
  for (const [source, call, item] of [
    [hundred, "(0,t.rV)", "r"], [room, "(0,d.uT)", "n"], [room, "(0,d.en)", "n"],
  ]) {
    const at = source.indexOf("return" + call);
    const stop = source.indexOf(".then(", at);
    assert.ok(at >= 0 && stop > at);
    assert.ok(source.includes(`[${item}.gameRoomId,${item}.currInning,${item}.roomInstanceId]`));
    for (const roomInstanceId of instances) {
      const row = { gameRoomId: 1000001, currInning: 2, roomInstanceId };
      const context = item === "r" ? { t: api, r: row, a: row.gameRoomId, n: row.currInning }
        : { d: api, n: row, r: row.gameRoomId, s: row.currInning };
      const { data, options } = await runInNewContext(source.slice(at + 6, stop), context);
      assert.deepEqual({ ...data }, { op: 52, gameRoomId: 1000001, currInning: 2, inningNum: 2, roomInstanceId });
      assert.equal(options, undefined);
    }
  }
});

test("served user-center requests preserve the room instance through hands and round detail", async (t) => {
  const pages = new URL("../../static/hall/_next/static/chunks/pages/", import.meta.url),
    appName = fs.readdirSync(pages).find((name) => /^_app[-.].*\.js$/.test(name))!,
    appSource = fs.readFileSync(new URL(appName, pages), "utf8"),
    chunks = new URL("../../static/hall/_next/static/chunks/", import.meta.url),
    roomName = fs.readdirSync(chunks).find((name) => /^2795-[a-f0-9]+\.js$/.test(name))!,
    roomSource = fs.readFileSync(new URL(roomName, chunks), "utf8"),
    adaptedApp = adaptHallUserCenterRoomInstance(appSource),
    adaptedRoom = adaptHallUserCenterRoomInstance(roomSource);
  assert.match(adaptedApp, /\.\.\.r\?\{roomInstanceId:r\}:\{\}/);
  assert.match(adaptedApp, /op:28,gameRoomId:e\.gameRoomId,roomInstanceId:e\.roomInstanceId/);
  assert.match(adaptedApp, /op:46,gameRoomId:e,inningNum:n,\.\.\.r\?\{roomInstanceId:r\}:\{\}/);
  assert.match(adaptedApp, /function h\(e,n,r\).*concat\(e,"_",r\|\|"","_",n\)/);
  assert.match(adaptedApp, /\(0,m\.B3\)\(n,r,t\.roomInstanceId\)/);
  assert.match(adaptedRoom, /c=Number\(n\.gameRoomId\),roomInstanceId=n\.roomInstanceId/);
  assert.match(adaptedRoom, /gameRoomId:c,roomInstanceId:roomInstanceId,pageNum:e/);
  assert.doesNotMatch(adaptedRoom, /gameRoomId:c,roomInstanceId:n\.roomInstanceId,pageNum:e/);
  assert.match(adaptedRoom, /\(0,d\.en\)\(r,s,n\.roomInstanceId\)/);
  assert.equal(adaptHallUserCenterRoomInstance(adaptedApp), adaptedApp);

  const app = express();
  mountHallAssets(app, fileURLToPath(new URL("../../static/", import.meta.url)));
  const get = await listen(t, () => app);
  const servedApp = await get("/_next/static/chunks/pages/" + appName),
    servedRoom = await get("/_next/static/chunks/" + roomName);
  assert.equal(servedApp.status, 200);
  assert.equal(servedRoom.status, 200);
  assert.match(servedApp.body, /op:28,gameRoomId:e\.gameRoomId,roomInstanceId:e\.roomInstanceId/);
  assert.match(servedRoom.body, /c=Number\(n\.gameRoomId\),roomInstanceId=n\.roomInstanceId/);
  assert.match(servedRoom.body, /gameRoomId:c,roomInstanceId:roomInstanceId,pageNum:e/);
  assert.doesNotMatch(servedRoom.body, /gameRoomId:c,roomInstanceId:n\.roomInstanceId,pageNum:e/);
  assert.match(servedRoom.body, /\(0,d\.en\)\(r,s,n\.roomInstanceId\)/);
});

test("asset adapters preserve source text, escape embedded origins and reject changed client layouts", () => {
  const pages = new URL("../../static/hall/_next/static/chunks/pages/", import.meta.url),
    name = fs.readdirSync(pages).find((name) => /^_app[-.].*\.js$/.test(name))!;
  const original = fs.readFileSync(new URL(name, pages), "utf8"),
    origin = "http://client.example/</script>";
  const adapted: string = adaptClientOrigin(original, origin);
  const startupAdapted = adaptHallIframeStartup(original);
  assert.ok(adapted.includes(JSON.stringify(origin).replaceAll("<", "\\u003c")));
  assert.ok(startupAdapted.includes('"&isWebHall=1").concat(y).concat(x))},0);return()=>clearTimeout(e)'));
  assert.match(startupAdapted, /"webHallReady"===[al]\.type/);
  assert.match(startupAdapted, /"webHallClientReady"===[al]\.type/);
  assert.match(startupAdapted, /n\.origin!==b|t\.origin!==e/);
  assert.equal(fs.readFileSync(new URL(name, pages), "utf8"), original);
  assert.throws(() => adaptHallIframeStartup("changed client"), /startup layout changed/);
  assert.throws(() => adaptClientOrigin("changed client", origin), /does not match/);
  assert.throws(() => adaptRoomListRefresh("changed room list"), /layout changed/);
  const normalized = withLoginQuery("/21/0?userId=42&token=issued", "2.0.1279");
  assert.equal(withLoginQuery(normalized, "2.0.1279"), normalized);
});
