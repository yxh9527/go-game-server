import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createApp } from "../../hall/src/create-app";
import { createSlotsService } from "../../slots/src/http/release";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../slots/src/core/pgEncryption";
import { createHttpHandlers } from "../../slots/src/http/handler";
import { openSlots } from "../../slots/src/rpc/index";
import {
  DoubleFortuneBetRequest,
  SlotCommonResponse,
  SlotGameInfoRequest,
} from "../../slots/src/proto/48";
import express from "express";

test("Web 提供页面并同源转发试玩、续登、旋转和历史，slots 端口只提供业务", async (t) => {
  const logs: string[] = [];
  const capture = (...args: unknown[]) => logs.push(JSON.stringify(args));
  const log = { log: capture, info: capture, warn: capture, error: capture, debug: capture };
  const app = express();
  const runtime = { log, dev: true, services: await openSlots({ env: "dev" }, true, log) };
  app.use("/prod", await createHttpHandlers({ log, dev: false }));
  app.use((await createSlotsService(runtime)).http);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await runtime.services.store.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const api = `http://127.0.0.1:${address.port}`;
  for (const path of ["/", "/48", "/48/index.html", "/common/go_brand_loader.js"]) {
    assert.equal((await fetch(api + path, { redirect: "manual" })).status, 404, path);
  }
  const health = await (await fetch(api + "/health")).json();
  assert.deepEqual(health.data, { service: "slots", env: "dev" });
  const web = await createApp({
    env: "dev",
    config: {
      slots_server: `127.0.0.1:${address.port}`,
      public: { hall_url: "http://hall.example" },
    },
    log: console,
    matchStore: { listMatches: () => [] },
    roomStore: { list: () => [] },
  });
  const frontend = web.listen(0, "127.0.0.1");
  t.after(() => frontend.close());
  await once(frontend, "listening");
  const webAddress = frontend.address();
  assert.ok(webAddress && typeof webAddress !== "string");
  const host = `http://127.0.0.1:${webAddress.port}`;
  for (const path of ["/48/", "/slots/48/", "/slots/48/index.html"]) {
    const response = await fetch(host + path + "?l=en&gid=48");
    const canonical = new URL(response.url);
    assert.equal(canonical.pathname, "/48/index.html");
    assert.equal(canonical.searchParams.get("l"), "en");
    assert.equal(canonical.searchParams.get("gid"), "48");
    assert.equal(canonical.searchParams.get("or"), "//" + canonical.host);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /\/common\/go_brand_loader\.js/);
  }
  const preview = await fetch(host + "/slots/48?l=en");
  const entry = new URL(preview.url);
  assert.equal(entry.origin, host);
  assert.equal(entry.pathname, "/48/index.html");
  assert.equal(entry.searchParams.get("l"), "en");
  assert.equal(entry.searchParams.get("or"), "//" + entry.host);
  assert.equal(entry.searchParams.get("btt"), "2");
  assert.equal(entry.searchParams.get("ot"), "local");
  assert.equal(preview.headers.get("referrer-policy"), "no-referrer");
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /<title>Double Fortune<\/title>/);
  const base = "/game-api/double-fortune/v4/";
  const pos = wirePosRaw(48);
  const post = (path: string, body: URLSearchParams | Buffer<ArrayBuffer>, cookie = "") =>
    fetch(host + path, {
      method: "POST",
      body,
      headers: Buffer.isBuffer(body)
        ? { origin: host, "content-type": "application/octet-stream" }
        : { origin: host, cookie },
    });
  const login = (tk: string, cookie = "") =>
    post(
      "/web-api/auth/session/v2/verifySession",
      new URLSearchParams({ gi: "48", btt: "2", pf: "2", otk: "local", tk, l: "zh" }),
      cookie,
    );
  const crossOrigin = await fetch(host + "/web-api/auth/session/v2/verifySession", {
    method: "POST",
    headers: { origin: "https://other.example" },
  });
  assert.equal(crossOrigin.status, 403);
  const initial = await login("null");
  const cookie = initial.headers.get("set-cookie")!.split(";")[0];
  const { dt: guest } = await initial.json();
  assert.equal(guest.pid, "0");
  assert.equal(guest.pcd, "");
  const atk: string = guest.tk;
  assert.ok(atk);
  assert.equal((await (await login("invalid", cookie)).json()).err.cd, "1302");
  assert.equal((await (await login(atk)).json()).err.cd, "1302");
  const proxy = (path: string, options = {}, session = cookie) =>
    post(
      "/web-api/game-proxy/" + path,
      new URLSearchParams({ atk, gid: "48", btt: "2", pf: "2", wk: "0_C", ...options }),
      session,
    );
  assert.equal((await (await proxy("v2/GameWallet/Get", {}, "")).json()).err.cd, "1302");
  const rule = await (await proxy("v2/GameRule/Get")).json();
  assert.deepEqual(rule.dt.rtp.Default, { min: 96.75, max: 96.75 });
  assert.equal(rule.dt.grtpi[0].gt, "Default");
  assert.equal((await (await proxy("v2/GameRule/Get", { atk: "invalid" })).json()).err.cd, "1302");
  const resources = await (
    await proxy("v2/Resources/GetByResourcesTypeIds", { rtids: "7" })
  ).json();
  const icon = resources.dt.find(
    (item: { rid: number; rtid: number }) => item.rid === 48 && item.rtid === 7,
  );
  const image = await fetch(host + icon.url);
  assert.equal(image.headers.get("content-type"), "image/png");
  await image.body?.cancel();
  const envelope = { atk, btt: 2, pf: 2, wk: "0_C" };
  const info = (token: string) =>
    post(
      base + "GameInfo/Get",
      Buffer.from(
        encodeSlotWire(
          SlotGameInfoRequest.toBinary(SlotGameInfoRequest.create({ ...envelope, atk: token })),
          12,
          pos,
        ),
      ),
    );
  const spin = (id: string, cs = 0.3, marker = 95) =>
    post(
      base + "Spin",
      Buffer.from(
        encodeSlotWire(
          DoubleFortuneBetRequest.toBinary(
            DoubleFortuneBetRequest.create({ ...envelope, id, cs, ml: 2 }),
          ),
          marker,
          pos,
        ),
      ),
    );
  async function decode(
    response: Response,
    expectedMarker = response.url.endsWith("/Spin") ? 95 : 12,
  ) {
    assert.equal(response.status, 200);
    const { plain, marker } = decodeSlotWire(new Uint8Array(await response.arrayBuffer()), pos);
    assert.equal(marker, expectedMarker);
    return SlotCommonResponse.fromBinary(plain, { readUnknownField: "throw" });
  }
  const start = await decode(await info(atk));
  assert.equal(start.ci?.mxl, 30);
  assert.equal(start.sid, "0");
  // 独立线上响应，不用本服编码器构造输入；只保留无凭证的响应字节。
  const captured: { gameInfo: string; spins: string[] } = JSON.parse(
    readFileSync(new URL("fixtures/48-responses.json", import.meta.url), "utf8"),
  );
  const fromDemo = (base64: string) => {
    const bytes = Buffer.from(base64, "base64");
    const { marker, plain } = decodeSlotWire(bytes, pos);
    const result = SlotCommonResponse.fromBinary(plain, { readUnknownField: "throw" });
    assert.deepEqual(
      Buffer.from(encodeSlotWire(SlotCommonResponse.toBinary(result), marker, pos)),
      bytes,
    );
    return result;
  };
  assert.deepEqual(start, fromDemo(captured.gameInfo));
  const demo = captured.spins.map(fromDemo);
  assert.deepEqual(
    demo.map(({ sc, tb, tw, bl }) => [sc, tb, tw, bl]),
    [
      [0, 18, 18, 100000],
      [0, 18, 0, 99982],
      [2, 18, 0, 99964],
    ],
  );
  assert.equal((await info("invalid")).status, 401);
  assert.equal((await spin("0", -1)).status, 400);
  const [first, repeated] = await Promise.all([
    spin("0", 0.3, 0).then((r) => decode(r, 0)),
    spin("0", 0.3, 255).then((r) => decode(r, 255)),
  ]);
  assert.deepEqual(first, repeated);
  assert.equal(first.blab, start.bl - 18);
  assert.equal(first.bl, Math.round((first.blab + first.tw) * 100) / 100);
  assert.equal((await spin("0", 0.9)).status, 400);
  let last = first;
  for (let i = 0; last.nst !== 1 && i < 100; i++) {
    last = await decode(await spin(last.sid));
    assert.equal(last.psid, first.sid);
    assert.equal(last.tb, 0);
  }
  assert.equal(last.nst, 1);
  const resume = await decode(await info(atk));
  assert.equal(resume.sid, last.sid);
  assert.equal(resume.ci?.bl, last.bl);
  const other = (await (await login("null")).json()).dt.tk;
  assert.equal((await decode(await info(other))).sid, "0");
  const resumed = (await (await login(atk, cookie)).json()).dt;
  assert.equal(resumed.tk, atk);
  assert.equal((await (await proxy("ServerManager/RefreshWallet")).json()).dt, true);
  assert.equal((await (await proxy("v2/GameWallet/Get")).json()).dt.cb, last.bl);
  const {
    dt: { bs },
  } = await (await proxy("v2/BetSummary/Get")).json();
  assert.equal(bs.btba, 18);
  assert.equal(bs.btwa, last.aw);
  const { dt } = await (await proxy("v2/BetHistory/Get", { bn: "1", rc: "15" })).json();
  assert.equal(dt.bh[0].bd.at(-1).gd.hashr, last.hashr);
  assert.deepEqual(
    (await (await proxy("v2/BetHistory/Get", { bn: "2", rc: "15" })).json()).dt.bh,
    [],
  );
  assert.equal((await post(base + "Spin", Buffer.alloc(1))).status, 400);
  assert.equal((await post(base + "Spin", Buffer.alloc(513))).status, 413);
  assert.equal(
    (await fetch(api + "/prod" + base + "Spin", { method: "POST", body: Buffer.alloc(1) })).status,
    503,
  );
  const rejected = await proxy("v2/BetHistory/Get", { rc: "0" });
  assert.equal(rejected.status, 400);
  const rejectedBody = await rejected.json();
  const messages = logs.map(line => JSON.parse(line));
  const details = messages.filter(([tag]) => tag === "slots proto").map(([, data]) => JSON.parse(data));
  const paid = details.find(item => item.response.sid === first.sid);
  assert.deepEqual(paid.response.rl, first.rl);
  assert.equal(paid.response.nst, first.nst);
  assert.equal(paid.request.id, "0");
  assert.equal(paid.request.cs, 0.3);
  assert.equal(details[0].response.ci.mxl, start.ci?.mxl);
  assert.ok(details.some(item => item.response.err?.cd === "INVALID_STAKE" && item.request.cs === -1));
  const webMessages = messages.filter(([tag]) => tag === "slots web").map(([, line]) => JSON.parse(line));
  assert.deepEqual(webMessages.find(item => item.requestId === rejected.headers.get("x-slots-request-id")).response, rejectedBody);
  const loginId = initial.headers.get("x-slots-request-id");
  assert.ok(loginId);
  const startup = webMessages.find(item => item.requestId === loginId);
  assert.deepEqual(startup.request, { gi: "48", btt: "2", pf: "2", l: "zh" });
  assert.deepEqual(startup.response.dt.uiogc, guest.uiogc);
  assert.ok(!("tk" in startup.response.dt) && !("ioph" in startup.response.dt));
  assert.ok(webMessages.some(item => item.response.err?.cd === "1302"));
  assert.ok(webMessages.some(item => item.response.dt?.cb === last.bl));
  assert.deepEqual(webMessages.find(item => item.request.rc === "15" && item.request.bn === "1").response.dt, dt);
  assert.deepEqual(webMessages.find(item => item.path.endsWith("/BetSummary/Get")).response.dt.bs, bs);
  const requests = new Set(messages.filter(([tag]) => tag === "slots protocol request").map(([, line]) => JSON.parse(line).requestId));
  for (const item of [...webMessages, ...details]) assert.ok(requests.has(item.requestId));
  assert.ok(!messages.some(([tag]) => tag === "slots response interrupted"));
  assert.ok(logs.every(line => !line.includes(atk) && !line.includes(guest.ioph) && !line.includes(cookie)));
});

// 等待服务端实际接收请求头再中断，避免用固定时间猜测连接状态。
test("未写完的 Slots 响应能按请求号定位，且不记录查询串", { timeout: 3000 }, async t => {
  const started = Promise.withResolvers<string>();
  const closed = Promise.withResolvers<{ requestId: string; path: string }>();
  const log = { ...console,
    debug(tag: string, data: { requestId: string }) {
      if (tag === "slots request") started.resolve(data.requestId);
    },
    warn(tag: string, data: { requestId: string; path: string }) {
      if (tag === "slots response interrupted") closed.resolve(data);
    },
  };
  const services = await openSlots({ env: "dev" }, true, log);
  const app = await createHttpHandlers({ log, dev: true, services });
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => { server.close(); await services.store.close(); });
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const path = "/game-api/leprechaun-riches/v2/GameInfo/Get";
  const req = request(`http://127.0.0.1:${addr.port}${path}?test=private`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "content-length": "30" },
  });
  req.on("error", (err: NodeJS.ErrnoException) => assert.equal(err.code, "ECONNRESET"));
  req.write("pf=2");
  const id = await started.promise;
  req.destroy();
  const interrupted = await closed.promise;
  assert.equal(interrupted.requestId, id);
  assert.equal(interrupted.path, path);
});
