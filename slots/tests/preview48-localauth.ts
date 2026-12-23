import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, request, type Frame, type Page, type Route } from "playwright-core";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../shared/pg-slot-wire";
import { DoubleFortuneBetRequest, SlotCommonResponse, SlotGameInfoRequest } from "../src/proto/48";

const source = process.env.SLOTS_DEMO_URL;
if (!source) throw new Error("请通过 SLOTS_DEMO_URL 提供 48 的 btt=2 试玩地址");
const demo = new URL(source);
if (
  demo.origin !== "https://m.eajzzxhro.com" ||
  demo.pathname !== "/48/index.html" ||
  demo.searchParams.getAll("btt").join() !== "2" ||
  demo.username ||
  demo.password
) {
  throw new Error("仅允许 48 试玩页面");
}
delete process.env.SLOTS_DEMO_URL;
const host = "http://127.0.0.1:9748";
const local = await request.newContext({
  baseURL: host,
  timeout: 8000,
  maxRedirects: 0,
});
const pos = wirePosRaw(48);
const cors = {
  "access-control-allow-origin": demo.origin,
  "access-control-allow-credentials": "true",
};
const login = await local.post("/web-api/auth/session/v2/verifySession", {
  form: { gi: "48", otk: "local", tk: "null", pf: "2", btt: "2" },
});
const { dt } = await login.json();
if (!dt?.tk || dt.st !== 1 || dt.gm[0].gid !== 48) throw new Error("本地试玩登录失败");
const atk: string = dt.tk;
const initial = "/game-api/double-fortune/v4/GameInfo/Get";
const spin = "/game-api/double-fortune/v4/Spin";
const formKeys: Record<string, true> = {
  gid: true,
  wk: true,
  pf: true,
  btt: true,
  dtf: true,
  dtt: true,
  bn: true,
  rc: true,
  isagw: true,
  lang: true,
  rtids: true,
};
const missing = new Set<string>();
let last: SlotCommonResponse | undefined;
let history: string[] = [];

// 浏览器仅向 demo 登录。独立 HTTP 上下文只向本机发起业务请求，绝不转发原始头、Cookie 或令牌。
async function dispatch(route: Route) {
  const req = route.request();
  const { hostname, pathname } = new URL(req.url());
  const api = pathname.startsWith("/game-api/") || pathname.startsWith("/web-api/");
  if (!api) {
    if (hostname !== demo.hostname && hostname !== "static.eajzzxhro.com") return route.continue();
    const response = await local.get(pathname, { maxRedirects: 1 });
    if (!response.ok()) missing.add(pathname);
    return route.fulfill({
      response,
      headers: {
        "content-type": response.headers()["content-type"],
        "access-control-allow-origin": "*",
      },
    });
  }
  if (hostname !== "api.eajzzxhro.com") return route.abort();
  if (req.method() === "OPTIONS")
    return route.fulfill({
      status: 204,
      headers: {
        ...cors,
        "access-control-allow-methods": "POST,OPTIONS",
        "access-control-allow-headers":
          req.headers()["access-control-request-headers"] ?? "content-type",
      },
    });
  if (req.method() !== "POST") return route.abort();
  let response;
  if (pathname === initial || pathname === spin) {
    const { marker, plain } = decodeSlotWire(req.postDataBuffer()!, pos);
    const type = pathname === initial ? SlotGameInfoRequest : DoubleFortuneBetRequest;
    const q = type.fromBinary(plain, { readUnknownField: "throw" });
    if (q.btt !== 2 || q.pf !== 2) return route.abort();
    const fields = { atk, btt: q.btt, pf: q.pf, wk: q.wk, cs: q.cs, ml: q.ml };
    const data =
      "id" in q
        ? DoubleFortuneBetRequest.toBinary(DoubleFortuneBetRequest.create({ ...fields, id: q.id }))
        : SlotGameInfoRequest.toBinary(SlotGameInfoRequest.create({ ...fields, wid: q.wid }));
    response = await local.post(pathname, {
      data: Buffer.from(encodeSlotWire(data, marker, pos)),
      headers: { "content-type": "application/octet-stream" },
    });
    if (response.ok()) {
      const reply = decodeSlotWire(await response.body(), pos);
      assert.equal(reply.marker, marker);
      last = SlotCommonResponse.fromBinary(reply.plain, { readUnknownField: "throw" });
    }
  } else if (pathname.startsWith("/web-api/auth/session/")) {
    if (process.env.PREVIEW_AUTH_MODE === "fresh") {
      response = await route.fetch();
      writeFileSync("/tmp/demo-verifySession-fresh.json", await response.text());
      return route.fulfill({ response });
    }
    if (process.env.PREVIEW_AUTH_MODE === "fresh-r") {
      const txt = readFileSync("/tmp/demo-verifySession-fresh.json", "utf8");
      const rand = crypto.randomUUID().toUpperCase();
      return route.fulfill({ status: 200, contentType: "application/json", body: txt.replace(/"tk":"[^"]*"/, `"tk":"${rand}"`) });
    }
    console.log("[auth]", pathname);
    response = await local.post(pathname, { form: Object.fromEntries(new URLSearchParams(req.postData() ?? "")) });
    if (response.ok() && process.env.PREVIEW_AUTH_MODE) {
      const mode = process.env.PREVIEW_AUTH_MODE;
      if (mode === "demo") {
        return route.fulfill({ status: 200, contentType: "application/json", body: readFileSync("/tmp/demo-verifySession-fresh.json", "utf8") });
      }
      const demo = JSON.parse(readFileSync("/tmp/demo-verifySession-fresh.json", "utf8")).dt;
      const body = await response.json();
      for (const field of mode.split(",")) {
        if (field === "u") body.dt.tk = body.dt.tk.toUpperCase();
        else if (field === "r") body.dt.tk = crypto.randomUUID().toUpperCase();
        else if (field.startsWith("occ.")) body.dt.occ[field.slice(4)] = demo.occ[field.slice(4)];
        else body.dt[field] = demo[field];
      }
      console.log("[auth-tk]", body.dt.tk);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    }
  } else if (pathname.startsWith("/web-api/game-proxy/")) {
    const params = new URLSearchParams(req.postData() ?? "");
    const form = Object.fromEntries([...params].filter(([k]) => Object.hasOwn(formKeys, k)));
    response = await local.post(pathname, { form: { ...form, atk } });
    if (pathname.endsWith("/BetHistory/Get") && response.ok()) {
      const { dt } = await response.json();
      history = dt.bh.flatMap((g: { bd: { tid: string }[] }) => g.bd.map((row) => row.tid));
    }
  } else return route.abort();
  if (!response.ok()) missing.add(pathname);
  if (pathname.startsWith("/web-api/auth/session/") && process.env.PREVIEW_AUTH_DELAY_MS) {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, Number(process.env.PREVIEW_AUTH_DELAY_MS));
    await promise;
  }
  console.log("[127.0.0.1]", pathname, response.status());
  return route.fulfill({
    response,
    headers: { ...cors, "content-type": response.headers()["content-type"] },
  });
}

async function play(page: Page, frame: Frame) {
  const canvas = frame.locator("#GameCanvas");
  const click = async (x: number, y: number) => {
    const box = await canvas.boundingBox();
    assert.ok(box);
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
  };
  const prior = last!;
  await page.waitForTimeout(1800);
  const [r] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname === spin,
      { timeout: 8000 },
    ),
    click(0.5, 0.89),
  ]);
  await r.finished();
  const result = last!;
  assert.notEqual(result.sid, prior.sid);
  assert.equal(Math.round(result.bl * 100), Math.round((prior.bl - result.tb + result.tw) * 100));
  await frame.waitForFunction(
    ({ bl, rl }) => {
      const game = (
        window as Window & {
          __require?: (name: string) => {
            dfDataSource?: {
              playerModel: { balance: number };
              transactionModel: { reels: number[] };
            };
          };
        }
      ).__require?.("DFDataSource")?.dfDataSource;
      return (
        game?.playerModel.balance === bl &&
        game.transactionModel.reels?.length === rl.length &&
        game.transactionModel.reels.every((symbol: number, i: number) => symbol === rl[i])
      );
    },
    { bl: result.bl, rl: result.rl },
    { timeout: 8000 },
  );
  console.log("[spin]", { sid: result.sid, bet: result.tb, win: result.tw, balance: result.bl });
  if (result.nst !== 1) throw new Error("当前进入免费局，需完成后才能核对历史");
  // 中奖时要等线奖轮播启动，提前点击只会跳过结算动画。
  await page.waitForTimeout(result.tw ? 6500 : 2600);
  await click(0.057, 0.796);
  const tab = (key: string) =>
    frame.locator(`#user-profile-${key}-button`).click({ timeout: 6000 });
  await tab("history");
  const id = new RegExp(result.sid.split("").join("\\s*"));
  await frame.getByText(id).first().click({ timeout: 8000 });
  await frame.getByText(id).nth(1).waitFor({ timeout: 8000 });
  assert.ok(history.includes(result.sid));
  await frame
    .getByText(/投注倍数|Bet Level/i)
    .first()
    .waitFor({ timeout: 6000 });
  await tab("paytable");
  await frame
    .getByText(/符号赔付值|Symbol Payout|Symbol Values/i)
    .first()
    .waitFor({ timeout: 6000 });
  await tab("rules");
  await frame
    .getByText(/30条固定中奖线|30 bet lines \(fixed\)/i)
    .first()
    .waitFor({ timeout: 6000 });
  assert.deepEqual([...missing], []);
  console.log("[passed] balance, reels, history, paytable, rules");
}

const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: ["--window-size=500,920"],
});
const page = await browser.newPage({ viewport: null, serviceWorkers: "block" });
page.setDefaultTimeout(12000);
await page.route("**/*", dispatch);
page.on("pageerror", (e) => console.warn("[pageerror]", e.name));
try {
  await page.goto(demo.href, { waitUntil: "domcontentloaded" }).catch(() => {
    throw new Error("48 试玩入口加载失败");
  });
  const frame = page.mainFrame();
  const button = frame.locator("#__startedButton");
  await button.click({ timeout: 24000 });
  await button.waitFor({ state: "hidden" });
  await frame.locator("#GameCanvas").waitFor({ state: "visible" });
  console.log("[ready] 48 demo 登录，本机结算");
  if (process.argv.includes("--check")) {
    try {
      await play(page, frame);
    } catch (error) {
      await page.screenshot({ path: ".playwright-cli/slots48-failure.png", timeout: 4000 });
      throw error;
    }
  } else await page.waitForEvent("close", { timeout: 0 });
} finally {
  if (missing.size) console.error("[missing]", [...missing]);
  await browser.close();
  await local.dispose();
}
