// node --import tsx test/browser/check-slots.ts [游戏编号 ...]。仅连接本机开发大厅，依赖 playwright-cli。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserFunctionSource } from "../../shared/browser-function-source";
import { checkLegacyHistory, type BetGroup, type LegacyExchange, type LegacySpin } from "../../slots/tests/legacyHistory";

const dir = mkdtempSync(join(tmpdir(), "slots-hall-"));
const session = `slots-${process.pid}-${Date.now()}`;
const file = join(dir, "check.js");
const cli = (...args: string[]) => execFileSync("playwright-cli", [`-s=${session}`, "--raw", ...args], {
  encoding: "utf8", cwd: dir, timeout: 900_000, maxBuffer: 64 * 1024 * 1024,
});

// 只声明 CLI 注入的浏览器边界；项目不链接全局安装的 Playwright 包。
interface Locator {
  first(): Locator;
  boundingBox(options?: { timeout: number }): Promise<DOMRect | null>;
  click(options: { timeout: number }): Promise<void>;
  waitFor(options: { timeout: number }): Promise<void>;
}
interface Frame {
  url(): string;
  isDetached(): boolean;
  locator(selector: string): Locator;
  evaluate<T>(read: () => T): Promise<T>;
  evaluate<T, A>(read: (arg: A) => T, arg: A): Promise<Awaited<T>>;
  evaluate(source: string): Promise<unknown>;
}
interface Recorder {
  harvest(options: { retries: number; retryDelayMs: number }): Promise<unknown>;
  harvestStore(): { groups: BetGroup[] };
}
interface WireRequest {
  url(): string;
  postData(): string | null;
  frame(): Frame;
}
interface Reply {
  json(): Promise<{ dt?: { si?: LegacySpin; ls?: { si: LegacySpin } }; err?: { cd?: string } }>;
  url(): string;
  status(): number;
  headers(): Record<string, string>;
  ok(): boolean;
  request(): WireRequest;
}
interface Page {
  context(): { browser(): { newContext(options: { viewport: { width: number; height: number } }): Promise<{
    newPage(): Promise<Page>; close(): Promise<void>;
  }> } };
  goto(url: string): Promise<void>;
  frames(): Frame[];
  mouse: { click(x: number, y: number, options: { delay: number }): Promise<void> };
  locator(selector: string): Locator;
  getByRole(role: string, options: { name: string; exact: boolean }): Locator;
  on(event: "request" | "requestfailed", listener: (request: WireRequest) => void): void;
  on(event: "response", listener: (response: Reply) => void): void;
  on(event: "console", listener: (message: { text(): string }) => void): void;
  on(event: "dialog", listener: (dialog: { type(): string; dismiss(): Promise<void> }) => void): void;
  waitForResponse(test: (r: Reply) => boolean, options: { timeout: number }): Promise<Reply>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options: { path: string; quality?: number; timeout?: number }): Promise<unknown>;
}
interface SceneNode {
  name: string;
  children: SceneNode[];
  activeInHierarchy: boolean;
  convertToWorldSpaceAR(point: { x: number; y: number }): { y: number };
}

// Playwright CLI 在浏览器进程外执行。每款独立上下文，退出重进保留该款原有试玩会话。
async function check(page: Page, id: string, dir: string, recorder: string) {
  const context = await page.context().browser().newContext({ viewport: { width: 440, height: 850 } });
  const p = await context.newPage();
  const result = { id, entries: 0, starts: 0, clicks: 0, spins: 0, info: 0, recoveries: [], errors: [], preserved: false };
  const trace: { ms: number; entry: number; event: string; data: unknown }[] = [];
  const network: { seq: number; ms: number; path: string; fields: Record<string, string>;
    requestId?: string; status?: number; receivedMs?: number; failed?: boolean; unreadable?: boolean; response?: unknown }[] = [];
  const traffic = new WeakMap<WireRequest, typeof network[number]>();
  const started = Date.now();
  const groups = new Map<string, BetGroup>();
  const legacy = id === "24" || id === "60";
  const exchanges: LegacyExchange[] = [];
  const requests = new WeakMap<WireRequest, LegacyExchange>();
  const log = (event: string, data: unknown) => {
    if (legacy) trace.push({ ms: Date.now() - started, entry: result.info, event, data });
  };
  const wait = (ms: number) => p.waitForTimeout(ms);
  const frame = () => p.frames().find(f => f.url().includes(`/${id}/index.html`));
  const card = p.locator(`li img[src$="/dianzi/${id}.webp"]`);
  const spin = /\/game-api\/[^/]+\/v[24]\/spin(?:[/?]|$)/i;
  let spinRequests = 0;
  const gameInfo = /\/game-api\/[^/]+\/v[24]\/gameinfo(?:\/get)?(?:\?|$)/i;
  let pending = 0;
  p.on("request", request => {
    if (!legacy) return;
    const path = request.url().split("?")[0].replace(/^https?:\/\/[^/]+/, "");
    if (!/^\/(?:web-api|game-api)\//.test(path)) return;
    // 保留解码前的业务表单值，绝不保存原始登录请求、URL 参数或会话标识。
    const allowed = path.startsWith("/web-api/")
      ? ["gi", "gid", "btt", "pf", "l", "lang", "rtids", "wk", "bn", "rc", "dtf", "dtt"]
      : ["id", "cs", "ml", "bn", "pf", "wk", "btt"];
    const fields = Object.fromEntries((request.postData() ?? "").split("&").map(pair => pair.split("="))
      .filter(([name]) => allowed.includes(name)));
    const packet = { seq: network.length + 1, ms: Date.now() - started, path, fields };
    network.push(packet);
    traffic.set(request, packet);
    const playing = spin.test(path);
    if (!playing && !gameInfo.test(path)) return;
    const exchange: LegacyExchange = { seq: exchanges.length + 1 };
    exchanges.push(exchange);
    requests.set(request, exchange);
    if (playing) {
      spinRequests++;
      exchange.id = fields.id ?? "";
    }
    log(playing ? "Spin.request" : "GameInfo.request", { seq: exchange.seq, networkSeq: packet.seq, ...fields });
  });
  p.on("requestfailed", request => {
    const packet = traffic.get(request);
    if (packet) packet.failed = true;
  });
  p.on("response", async r => {
    const packet = traffic.get(r.request());
    if (packet) {
      packet.status = r.status();
      packet.requestId = r.headers()["x-slots-request-id"];
      packet.receivedMs = Date.now() - started;
      const login = /^\/web-api\/auth\/session\/v2\/verify(?:OperatorPlayer)?Session$/i.test(packet.path);
      if (login || /^\/web-api\/game-proxy\/v2\/(?:GameName\/Get|Resources\/GetByResourcesTypeIds|GameWallet\/Get)$/i.test(packet.path)) {
        try {
          const reply = await r.json();
          if (login) {
            const dt = reply.dt as Record<string, unknown> | undefined;
            const keys = ["st", "cc", "cs", "geu", "lau", "bau", "gm", "gcv", "jc", "uiogc", "ec"];
            packet.response = {
              dt: dt ? Object.fromEntries(keys.filter(k => k in dt).map(k => [k, dt[k]])) : null,
              err: reply.err ? { cd: reply.err.cd } : null,
            };
          } else packet.response = reply;
        } catch {
          packet.unreadable = true;
        }
        return;
      }
    }
    const path = r.url().split("?")[0];
    if (!path.includes("/game-api/")) return;
    if (!r.ok()) result.errors.push(`${path}: ${r.status()}`);
    const playing = spin.test(path);
    if (playing) result.spins++;
    else if (gameInfo.test(path)) result.info++;
    else return;
    if (!legacy) return;
    const sent = requests.get(r.request());
    if (!sent) return result.errors.push(`${path} 缺少原请求`);
    pending++;
    try {
      const reply = await r.json();
      const { dt, err } = reply;
      if (packet) packet.response = reply;
      const si = playing ? dt?.si : dt?.ls?.si;
      if (err || !si) return result.errors.push(`${path}: ${err?.cd ?? "无结果"}`);
      sent.si = si;
      if (playing) log("Spin.link", { seq: sent.seq, id: sent.id, sid: si.sid });
      log(playing ? "Spin" : "GameInfo", { seq: sent.seq });
    } catch (error) {
      result.errors.push(String(error).split("\n")[0]);
    } finally {
      pending--;
    }
  });
  p.on("console", m => {
    const reason = m.text();
    if (!reason.startsWith("[slots]")) return;
    log("recovery", reason);
    result.recoveries.push(reason.slice(0, 90));
  });
  p.on("dialog", async d => {
    result.errors.push(d.type());
    await d.dismiss();
  });
  let lastStart: Frame | undefined;
  // 卡住后不得再发请求或切换页面；保留本帧已经收下的历史供离线核对。
  async function harvest(cachedOnly = false) {
    if (!legacy || !lastStart || lastStart.isDetached() || !result.spins) return;
    const records = await lastStart.evaluate(async (passive: boolean) => {
      const rec = (window as Window & { __ELEE_REC?: Recorder }).__ELEE_REC;
      if (!rec) throw Error("游戏 frame 中没有 autospin 记录器，无法核对历史");
      if (!passive) await rec.harvest({ retries: 2, retryDelayMs: 800 });
      return rec.harvestStore().groups;
    }, cachedOnly);
    for (const group of records) groups.set(String(group.tid), group);
    log("BetHistory", { cachedOnly, groups: records.length, rows: records.reduce((n, g) => n + g.bd.length, 0) });
  }
  const sample = async () => {
    const f = frame();
    if (!f) return null;
    try {
      if (f !== lastStart) return await f.evaluate(() => ({
        start: !!document.querySelector("#get-started-text, #__startedButton"),
        text: document.body?.innerText.slice(0, 90),
      }));
      return await f.evaluate(() => {
        const state = (window as Window & {
          System?: { get(name: string): { TransactionStateMachineHandler?: {
            getState(): string; getNextState?(): string; hasOnHoldTransition?(): boolean;
          } } | undefined };
        }).System?.get?.("bvframework")?.TransactionStateMachineHandler;
        const start = document.querySelector("#get-started-text, #__startedButton");
        return { start: !!start, phase: state?.getState?.(), next: state?.getNextState?.(),
          held: state?.hasOnHoldTransition?.(), text: document.body?.innerText.slice(0, 90) };
      });
    } catch (error) {
      if (f.isDetached() || f !== frame()) return null;
      throw error;
    }
  };
  // 异常可能在等待按钮、抓取历史或截图时发生；下一次主动操作前重新确认。
  function checkProgress() {
    if (result.errors.length) throw Error("交易或页面异常");
  }
  // idle 在连消两把之间也可能短暂出现，要求持续回闲且没有自动续转。
  const ready = async (entering: boolean, previousInfo = 0) => {
    let deadline = Date.now() + (entering ? 70_000 : 100_000);
    let idle = 0, last = result.spins, status, phase;
    do {
      await wait(250);
      status = await sample();
      const current = status?.start ? "start" : status?.phase ?? "loading";
      const transition = `${current}:${status?.next}:${status?.held}`;
      if (transition !== phase) {
        log("phase", { state: current, next: status?.next, held: status?.held });
        phase = transition;
      }
      checkProgress();
      if (entering && status?.start && frame() !== lastStart) {
        const f = frame();
        const start = f.locator("#__startedButton, #get-started-text").first();
        const box = await start.boundingBox({ timeout: 2000 }).catch(() => null);
        if (!box || box.width < 5 || f !== frame()) continue;
        await wait(400);
        if (f !== frame()) continue;
        checkProgress();
        if (recorder) await f.evaluate(recorder);
        checkProgress();
        log("start.click", result.starts + 1);
        await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 60 });
        lastStart = f;
        result.starts++;
      }
      if (last !== result.spins) deadline = Date.now() + 100_000;
      // 60 的免费开场、自动转动间隙也会报告 idle；必须等末把 nst=1，且普通按钮已显示。
      const settled = !legacy || (result.info > previousInfo && !pending && spinRequests === result.spins &&
        exchanges.at(-1)?.si?.nst === 1);
      if (settled && status?.phase === "idle" && !status.start && last === result.spins) {
        if (++idle >= 7) {
          if (id !== "60" || await frame().evaluate(() => {
            function visible(n: SceneNode): boolean {
              if (!n.activeInHierarchy) return false;
              return n.name === "spin_button_controller" || n.children.some(visible);
            }
            return visible(window.cc.director.getScene());
          })) return;
          idle = 0;
        }
      } else idle = 0;
      last = result.spins;
    } while (Date.now() < deadline);
    throw Error(`未回闲: ${JSON.stringify(status)}`);
  };
  try {
    await p.goto("http://127.0.0.1:11042/2000/99/?userId=10001&userToken=dev&openId=10001&v=2.0.1279");
    for (let i = 0; i < (id === "60" ? 6 : 2); i++) {
      const before = result.info;
      await card.click({ timeout: 10000 });
      await ready(true, before);
      if (result.info === before) throw Error("未收到 GameInfo");
      result.entries++;
      const f = frame();
      const canvas = await f.locator("canvas").first().boundingBox();
      // 127 的控制器覆盖全屏；以画面中箭头/按钮而非控制器父节点的中心为准。
      const y = await f.evaluate(() => {
        const engine = window.cc;
        const size = engine.view.getVisibleSize();
        const origin = engine.view.getVisibleOrigin();
        function find(n: SceneNode): number | undefined {
          if (!n.activeInHierarchy) return;
          if (n.name === "spin_button_controller" || n.name === "spin_button") {
            const ratio = 1 - (n.convertToWorldSpaceAR(engine.v2(0, 0)).y - origin.y) / size.height;
            if (ratio > 0.80 && ratio < 0.94) return ratio;
          }
          for (const child of n.children) {
            const hit = find(child);
            if (hit) return hit;
          }
        }
        return find(engine.director.getScene());
      });
      if (!y && id !== "127") throw Error("未找到 Spin 按钮");
      for (let k = 0; k < (id === "1695365" ? 5 : 3); k++) {
        checkProgress();
        log("Spin.click", { click: result.clicks + 1, priorRequests: spinRequests });
        const [r] = await Promise.all([
          p.waitForResponse(r => spin.test(r.url()) && r.request().frame() === f, { timeout: 11000 }),
          p.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * (y ?? 0.865), { delay: 95 }),
        ]);
        if (!r.ok()) throw Error(`Spin HTTP ${r.status()}`);
        result.clicks++;
        await ready(false);
      }
      checkProgress();
      await harvest();
      await p.screenshot({ path: `${dir}/${id}-${i}.jpg`, quality: 78 });
      checkProgress();
      await p.getByRole("button", { name: "返回", exact: true }).click({ timeout: 5000 });
      checkProgress();
      await p.getByRole("button", { name: "确认", exact: true }).click({ timeout: 5000 });
      await card.waitFor({ timeout: 9000 });
    }
    checkProgress();
  } catch (error) {
    result.preserved = true;
    result.errors.push(String(error).split("\n")[0], await sample().catch(e => String(e).split("\n")[0]));
    await p.screenshot({ path: `${dir}/${id}-error.jpg`, timeout: 4000 }).catch(() => {});
    await harvest(true).catch(e => result.errors.push(String(e).split("\n")[0]));
  }
  if (!result.preserved) await context.close();
  if (!legacy) return result;
  return { ...result, exchanges, network, trace, groups: [...groups.values()] };
}

const ids = process.argv.slice(2);
if (!ids.length) ids.push(...readFileSync(new URL("../../slots/task.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map(row => row.split(",")[0]));
for (const id of ids) if (!/^\d+$/.test(id)) throw Error(`无效游戏编号: ${id}`);
console.log("截图和结果:", dir);
const source = browserFunctionSource(check);
let keepOpen = false;
try {
  cli("open", "--headed", "about:blank");
  for (const id of ids) {
    let recorder = "";
    if (id === "24" || id === "60") {
      const scripts = new URL("../../.codex/skills/slot-autospin/scripts/", import.meta.url);
      const configs = JSON.parse(readFileSync(new URL("msg-recorder-config.json", scripts), "utf8"));
      const config = configs[id] ?? configs.default;
      const script = readFileSync(new URL("msg-recorder.js", scripts), "utf8");
      recorder = `window.__GOGAME_ELEC_API=location.origin;window.__ELEE_REC_CONFIG=${JSON.stringify(config)};\n${script}`;
    }
    writeFileSync(file, `async page => (${source})(page, ${JSON.stringify(id)}, ${JSON.stringify(dir)}, ${JSON.stringify(recorder)})`);
    // CLI 超时或导出失败也不能在 finally 里销毁可能仍存活的现场。
    keepOpen = true;
    const raw = cli("run-code", `--filename=${file}`);
    if (!raw.trim().startsWith("{")) throw Error(`游戏 ${id} 未返回有效采集结果`);
    const { exchanges, network, trace, groups, ...summary } = JSON.parse(raw);
    for (const packet of network ?? []) {
      const status = packet.failed ? "传输失败" : packet.unreadable ? "回包不可读" : packet.status ?? "未收到响应";
      console.log(`[${id} #${packet.seq}] ${packet.path} ${status} requestId=${packet.requestId ?? "-"}`);
    }
    if (exchanges) {
      // trace 以响应到达顺序展示，network 按发送顺序保留完整交易信封。
      for (const item of trace) if (item.event === "Spin" || item.event === "GameInfo") {
        item.seq = item.data.seq;
        item.data = exchanges[item.seq - 1].si;
      }
      try {
        const coverage = checkLegacyHistory(id, exchanges, groups);
        summary.coverage = coverage;
        if (coverage.missing.length) summary.errors.push("已结算 Spin 缺少历史");
        if (coverage.pending.length) summary.errors.push("验收结束时仍有未结局");
      } catch (error) {
        summary.errors.push(String(error).split("\n")[0]);
      }
    }
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ ...summary, network, trace, groups },
      (key, value) => /^(atk|otk?|tk|token|userToken|authorization|cookie|password|ioph)$/i.test(key) ? undefined : value),
      { mode: 0o600 });
    for (const { ms, entry, event, data } of trace ?? []) {
      const message = data && (event === "Spin" || event === "GameInfo")
        ? `sid=${data.sid} psid=${data.psid} ${data.st}→${data.nst} 下注=${data.tb} 派奖=${data.tw} 累计=${data.aw} 余额=${data.bl}` +
          ` cwc=${data.cwc} pcwc=${data.pcwc}` + (data.fs ? ` 免费剩余=${data.fs.s}/${data.fs.ts} 倍率=${data.fs.m}` : "")
        : JSON.stringify(data);
      console.log(`[${id} 入场${entry} +${ms}ms] ${event} ${message}`);
    }
    console.log(JSON.stringify(summary));
    if (summary.errors.length) process.exitCode = 1;
    keepOpen = summary.preserved;
    if (keepOpen) break;
  }
} finally {
  rmSync(file, { force: true });
  if (keepOpen) console.error(`停止操作，保留浏览器会话 ${session}。排查结束后手动关闭：playwright-cli -s=${session} close`);
  else cli("close");
}
