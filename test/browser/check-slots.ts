// node --import tsx test/browser/check-slots.ts [游戏编号 ...]。仅连接本机开发大厅，依赖 playwright-cli。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserFunctionSource } from "../../shared/browser-function-source";

const dir = mkdtempSync(join(tmpdir(), "slots-hall-"));
const session = `slots-${process.pid}`;
const file = join(dir, "check.js");
const cli = (...args: string[]) => execFileSync("playwright-cli", [`-s=${session}`, "--raw", ...args], {
  encoding: "utf8", cwd: dir, timeout: 300_000,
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
}
interface Reply {
  url(): string;
  status(): number;
  ok(): boolean;
  request(): { frame(): Frame };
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
async function check(page: Page, id: string, dir: string) {
  const context = await page.context().browser().newContext({ viewport: { width: 440, height: 850 } });
  const p = await context.newPage();
  const result = { id, entries: 0, starts: 0, clicks: 0, spins: 0, info: 0, recoveries: [], errors: [] };
  const wait = (ms: number) => p.waitForTimeout(ms);
  const frame = () => p.frames().find(f => f.url().includes(`/${id}/index.html`));
  const card = p.locator(`li img[src$="/dianzi/${id}.webp"]`);
  const spin = /\/game-api\/[^/]+\/v[24]\/spin(?:[/?]|$)/i;
  p.on("response", r => {
    const path = r.url().split("?")[0];
    if (!path.includes("/game-api/")) return;
    if (!r.ok()) result.errors.push(`${path}: ${r.status()}`);
    else if (spin.test(path)) result.spins++;
    else if (/\/gameinfo(?:\/get)?$/i.test(path)) result.info++;
  });
  p.on("console", m => {
    if (m.text().startsWith("[slots]")) result.recoveries.push(m.text().slice(0, 90));
  });
  p.on("dialog", async d => {
    result.errors.push(d.type());
    await d.dismiss();
  });
  let lastStart: Frame | undefined;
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
          System?: { get(name: string): { TransactionStateMachineHandler?: { getState(): string } } | undefined };
        }).System?.get?.("bvframework")?.TransactionStateMachineHandler;
        const start = document.querySelector("#get-started-text, #__startedButton");
        return { start: !!start, phase: state?.getState?.(), text: document.body?.innerText.slice(0, 90) };
      });
    } catch (error) {
      if (f.isDetached() || f !== frame()) return null;
      throw error;
    }
  };
  // idle 在连消两把之间也可能短暂出现，要求持续回闲且没有自动续转。
  const ready = async (entering: boolean) => {
    const deadline = Date.now() + (entering ? 70_000 : 100_000);
    let idle = 0, last = result.spins, status;
    do {
      await wait(250);
      status = await sample();
      if (result.errors.length) throw Error("交易或页面异常");
      if (entering && status?.start && frame() !== lastStart) {
        const f = frame();
        const start = f.locator("#__startedButton, #get-started-text").first();
        const box = await start.boundingBox({ timeout: 2000 }).catch(() => null);
        if (!box || box.width < 5 || f !== frame()) continue;
        await wait(400);
        if (f !== frame()) continue;
        await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { delay: 60 });
        lastStart = f;
        result.starts++;
      }
      if (status?.phase === "idle" && !status.start && last === result.spins) {
        if (++idle >= 7) return;
      } else idle = 0;
      last = result.spins;
    } while (Date.now() < deadline);
    throw Error(`未回闲: ${JSON.stringify(status)}`);
  };
  try {
    await p.goto("http://127.0.0.1:11042/2000/99/?userId=10001&userToken=dev&openId=10001&v=2.0.1279");
    for (let i = 0; i < 2; i++) {
      const before = result.info;
      await card.click({ timeout: 10000 });
      await ready(true);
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
        const [r] = await Promise.all([
          p.waitForResponse(r => spin.test(r.url()) && r.request().frame() === f, { timeout: 5000 }),
          p.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * (y ?? 0.865), { delay: 95 }),
        ]);
        if (!r.ok()) throw Error(`Spin HTTP ${r.status()}`);
        result.clicks++;
        await ready(false);
      }
      await p.screenshot({ path: `${dir}/${id}-${i}.jpg`, quality: 78 });
      await p.getByRole("button", { name: "返回", exact: true }).click({ timeout: 5000 });
      await p.getByRole("button", { name: "确认", exact: true }).click({ timeout: 5000 });
      await card.waitFor({ timeout: 9000 });
    }
  } catch (error) {
    result.errors.push(String(error).split("\n")[0], await sample().catch(e => String(e).split("\n")[0]));
    await p.screenshot({ path: `${dir}/${id}-error.jpg`, timeout: 4000 }).catch(() => {});
  } finally {
    await context.close();
  }
  return result;
}

const ids = process.argv.slice(2);
if (!ids.length) ids.push(...readFileSync(new URL("../../slots/task.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map(row => row.split(",")[0]));
console.log("截图和结果:", dir);
const source = browserFunctionSource(check);
try {
  cli("open", "--headed", "about:blank");
  for (const id of ids) {
    if (!/^\d+$/.test(id)) throw Error(`无效游戏编号: ${id}`);
    writeFileSync(file, `async page => (${source})(page, ${JSON.stringify(id)}, ${JSON.stringify(dir)})`);
    const raw = cli("run-code", `--filename=${file}`);
    writeFileSync(join(dir, `${id}.json`), raw);
    console.log(raw.trim());
    if (!raw.trim().startsWith("{") || JSON.parse(raw).errors.length) process.exitCode = 1;
  }
} finally {
  cli("close");
  rmSync(file, { force: true });
}
