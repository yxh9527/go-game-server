import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { releaseHttpHandler } from "../../shared/http-release";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../shared/pg-slot-wire";
import { createHttpHandlers } from "../src/http/handler";
import { openSlots } from "../src/rpc/index";
import { DoubleFortuneBetRequest, SlotCommonResponse, SlotGameInfoRequest } from "../src/proto/48";
import express from "express";

const logs: string[] = [];
const capture = (...args: unknown[]) => logs.push(JSON.stringify(args));
const log = { log: capture, info: capture, warn: capture, error: capture, debug: capture };
const app = express();
const runtime = { log, dev: true, services: await openSlots({ env: "dev" }, true, log) };
app.use("/prod", await createHttpHandlers({ log, dev: false }));
app.use(
  releaseHttpHandler("slots/src/http/handler", false, await createHttpHandlers(runtime), [runtime]),
);
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const host = `http://127.0.0.1:${address.port}`;
  const preview = await fetch(host + "/");
  const entry = new URL(preview.url);
  assert.equal(entry.origin, host);
  assert.equal(entry.pathname, "/48/index.html");
  assert.equal(entry.searchParams.get("btt"), "2");
  assert.equal(entry.searchParams.get("ot"), "local");
  const full = await fetch(
    host + "/48/index.html?ot=demo-token&l=en&btt=2&or=opaque&__hv=hv&__sv=sv",
    {
      redirect: "manual",
    },
  );
  assert.equal(full.status, 200);
  await full.body?.cancel();
  const partial = await fetch(host + "/48/index.html?ot=demo-token&__hv=hv&__sv=sv", {
    redirect: "manual",
  });
  assert.equal(partial.status, 302);
  const location = new URL(partial.headers.get("location")!, host);
  assert.equal(location.searchParams.get("ot"), "demo-token");
  assert.equal(location.searchParams.get("__hv"), "hv");
  assert.equal(location.searchParams.get("__sv"), "sv");
  assert.equal(location.searchParams.get("l"), "zh");
  assert.equal(location.searchParams.get("btt"), "2");
  assert.equal(preview.headers.get("referrer-policy"), "no-referrer");
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get("content-type")!, /^text\/html/);
  await preview.body?.cancel();
  assert.equal((await fetch(host + "/prod/48/index.html")).status, 503);
  const base = "/game-api/double-fortune/v4/";
  const pos = wirePosRaw(48);
  const post = (path: string, body: URLSearchParams | Buffer<ArrayBuffer>, cookie = "") =>
    fetch(host + path, {
      method: "POST",
      body,
      headers: Buffer.isBuffer(body) ? { "content-type": "application/octet-stream" } : { cookie },
    });
  const login = (tk: string, cookie = "") =>
    post(
      "/web-api/auth/session/v2/verifySession",
      new URLSearchParams({ gi: "48", btt: "2", pf: "2", otk: "local", tk, l: "zh" }),
      cookie,
    );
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
  assert.equal((await post("/prod" + base + "Spin", Buffer.alloc(1))).status, 503);
  assert.ok(logs.some((line) => line.includes(first.sid)));
  assert.ok(logs.every((line) => !line.includes(atk)));
  console.log("48 HTTP: session, retry, resume, settlement, history, limits and logs passed");
} finally {
  server.close();
  await runtime.services.store.close();
}
