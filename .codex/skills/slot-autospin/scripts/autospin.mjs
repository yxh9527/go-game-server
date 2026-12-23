#!/usr/bin/env bun
// Drives a PG elec slot autospin harness in a live browser tab.
//
// Game-agnostic: the game is whatever `/<gid>/index.html` frame the page hosts, and the local
// build lives at `static/client/elec/<gid>/`. Switching games means changing that number
// (135 → 106 …) in the URL; nothing here hardcodes a game id.
//
//   bun ./.codex/skills/slot-autospin/scripts/autospin.mjs <command> [options]
//
// Commands: inject | status | start | stop | clear | harvest | dump | watch
//
// One self-contained file on purpose: the skill must not depend on another skill's helper.
// The recorder (`static/client/elec/shared/msg-recorder.js`) is injected into the *game frame*,
// which is where the Spin XHR lives. It learns the protobuf request/response types from real
// traffic, so one manual spin must happen before `start` can synthesise requests.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);
// 技能自带一份记录器,不依赖仓库里的路径:换游戏、换仓库都能直接跑。
// 想用仓库里正在改的那版就传 --recorder static/client/elec/shared/msg-recorder.js。
const RECORDER = path.join(SCRIPT_DIR, "msg-recorder.js");

// 按当前 frame 的游戏编号选择协议配置。
function detectGameId(session) {
  const source = [
    "async page => {",
    "  const urls = page.frames().map(f => f.url());",
    "  return JSON.stringify(urls);",
    "}",
    "",
  ].join("\n");
  const dir = mkdtempSync(path.join(tmpdir(), "slot-autospin-"));
  const file = path.join(dir, "code.js");
  writeFileSync(file, source, "utf8");
  const raw = cli(session, ["--raw", "run-code", "--filename", file]).trim();
  let urls = [];
  try {
    const parsed = JSON.parse(raw);
    urls = Array.isArray(parsed) ? parsed : JSON.parse(parsed);
  } catch {
    urls = [];
  }
  for (const rawUrl of urls) {
    try {
      const url = new URL(rawUrl);
      const match = /\/(\d+)\/index\.html/.exec(url.pathname);
      if (match) return match[1];
      const gid = url.searchParams.get("gid");
      if (gid) return gid;
    } catch {
      // about:blank 或非 http 页面跳过
    }
  }
  return null;
}

function pickRecorder(args, session) {
  const explicit = valueOf(args, "--recorder");
  return { recorder: explicit ? path.resolve(explicit) : RECORDER, gid: detectGameId(session) };
}

const USAGE = `Usage: bun ./.codex/skills/slot-autospin/scripts/autospin.mjs <command> [options]

  open     <url>              open a headed page with browser window width 500
  inject                      inject / hot-replace the recorder (keeps counters + harvested rounds)
  status                      rounds, spins, harvested records, coverage, stop reason
  start    [--count N] [--rounds N] [--harvest N] [--pause-ms N] [--delay-ms N] [--keep]
                              [--pft VALUE|random]  values by game: 84/85 0|1|2, 67 2|3|4|5|6
                              begin autospin (clears counters unless --keep;
                              default --rounds 1, --harvest 0 = unlimited)
  farm     [--rounds N] [--harvest N] [--out base.json] [--max-restarts N]
                              [--interval S] [--pause-ms N] [--delay-ms N] [--rows N] [--harvest-delay N]
                              [--check-seconds N] [--stall-seconds N]
                              [--pft VALUE|random]  values by game: 84/85 0|1|2, 67 2|3|4|5|6
                              [--url URL]  reopen this URL if the page/session is gone
                              farm N rounds (default 1), ensure >=1 group saved;
                              check health every N s (default 60) and recover if no
                              progress for --stall-seconds (default 120);
                              dump + reload/reopen page and resume on server/game errors
  stop                        stop autospin, keep the data
  clear                       clear messages + counters + coverage (harvested rounds are kept)
  harvest                     pull the recent window now and verify it is complete
  dump     <out.json> [--chunk N] [--kind store|messages]
                              write harvested rounds (or raw messages) to disk
  monitor  [--out base.json] [--total N] [--interval S] [--once]
                              report combined progress: unique groups across saved
                              dump files + in-page memory, e.g. 1234/10000
  watch    [--rounds N] [--interval S]
                              poll until autospin stops

Common options: --session NAME (default: playwright-cli's default session)`;

const FLAGS_WITH_VALUE = new Set([
  "--session", "--chunk", "--kind", "--count", "--rounds", "--harvest",
  "--pause-ms", "--delay-ms", "--interval", "--out", "--max-restarts", "--recorder",
  "--pft", "--url", "--check-seconds", "--stall-seconds", "--report-seconds", "--total",
  "--harvest-delay",
]);

function positionals(list) {
  const out = [];
  for (let index = 0; index < list.length; index += 1) {
    const arg = list[index];
    if (FLAGS_WITH_VALUE.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) continue;
    out.push(arg);
  }
  return out;
}

function valueOf(list, flag) {
  const index = list.indexOf(flag);
  return index === -1 ? null : list[index + 1];
}

function numberArg(list, flag, fallback) {
  const raw = valueOf(list, flag);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${flag} 需要数字,收到 ${raw}`);
  return value;
}

// --- page plumbing -------------------------------------------------------------------------

// The slot runs in a nested frame under a lobby. Prefer an `/index.html` frame that owns a game
// runtime; fall back to any frame with a runtime, then to the main frame.
const PICK_FRAME = [
  "  const pickFrame = async (page) => {",
  "    let fallback = null;",
  "    for (const frame of page.frames()) {",
  "      let owns = false;",
  "      try {",
  '        owns = await frame.evaluate(() => typeof window.cc !== "undefined" || typeof window.shell !== "undefined" || !!window.__ELEE_REC);',
  "      } catch { owns = false; }",
  "      if (!owns) continue;",
  "      if (/\\/index\\.html/.test(frame.url())) return frame;",
  "      if (!fallback) fallback = frame;",
  "    }",
  "    return fallback || page.mainFrame();",
  "  };",
].join("\n");

function cli(session, args) {
  const result = spawnSync(
    "playwright-cli",
    [...(session ? [`-s=${session}`] : []), ...args],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 512 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim().slice(0, 800);
    throw new Error(`playwright-cli ${args.join(" ")} exited with ${result.status}: ${detail}`);
  }
  return String(result.stdout);
}

// `body` is page-context source, run as an async IIFE inside the game frame: it may `await` and
// `return`. The result is JSON-serialised in the page and again by run-code, so parse twice.
function runPageCode(session, source) {
  const dir = mkdtempSync(path.join(tmpdir(), "slot-autospin-"));
  const file = path.join(dir, "code.js");
  writeFileSync(file, source, "utf8");
  const raw = cli(session, ["--raw", "run-code", "--filename", file]).trim();
  try {
    const once = JSON.parse(raw);
    return typeof once === "string" ? JSON.parse(once) : once;
  } catch {
    throw new Error(`run-code did not return JSON: ${raw.slice(0, 400)}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForGameReady(session, timeoutMs = 90000) {
  const source = [
    "async page => {",
    "  for (const frame of page.frames()) {",
    "    try {",
    "      const ok = await frame.evaluate(() => typeof cc !== 'undefined' && !!cc.ENGINE_VERSION);",
    "      if (ok) return JSON.stringify({ ready: true, url: frame.url() });",
    "    } catch {}",
    "  }",
    "  return JSON.stringify({ ready: false });",
    "}",
    "",
  ].join("\n");
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = runPageCode(session, source);
      if (result && result.ready) return result;
    } catch (error) {
      lastError = error;
      if (/modal state|dialog/i.test(String(error && error.message))) {
        try {
          cli(session, ["dialog-accept"]);
        } catch {
          // 对话框已经处理或不存在的报错忽略。
        }
      }
    }
    await sleep(1000);
  }
  throw new Error(`等待游戏页面就绪超时 (${timeoutMs}ms)${lastError ? `: ${lastError.message}` : ""}`);
}

function clickStartButton(session) {
  const source = [
    "async page => {",
    PICK_FRAME,
    "  const frame = await pickFrame(page);",
    "  const btn = frame.locator('#__startedButton');",
    "  try {",
    "    if ((await btn.count()) === 0) return JSON.stringify({ clicked: false });",
    "    if (!(await btn.first().isVisible())) return JSON.stringify({ clicked: false });",
    "    await btn.first().click({ timeout: 3000 });",
    "    return JSON.stringify({ clicked: true });",
    "  } catch (error) {",
    "    return JSON.stringify({ clicked: false, error: String((error && error.message) || error) });",
    "  }",
    "}",
    "",
  ].join("\n");
  return runPageCode(session, source);
}

function readGameConfig(gid) {
  try {
    const allConfigs = JSON.parse(readFileSync(path.join(SCRIPT_DIR, "msg-recorder-config.json"), "utf8"));
    return allConfigs[gid] || allConfigs.default || {};
  } catch {
    return {};
  }
}

function pickValuesForGid(gid) {
  const pick = readGameConfig(gid).pick;
  return pick && Array.isArray(pick.values) && pick.values.length ? pick.values.map(Number) : [0, 1, 2];
}

function assertPickArg(raw, gid) {
  if (raw === null || raw === "random") return;
  const num = Number(raw);
  const values = pickValuesForGid(gid);
  if (!(Number.isInteger(num) && values.includes(num))) {
    throw new Error(`--pft 只能是 ${values.join("/")} 或 random（游戏 ${gid || "?"}），收到 ${raw}`);
  }
}

function clickSpin(session) {
  const config = readGameConfig(detectGameId(session));
  const ratio = typeof config.spinButtonY === "number" ? config.spinButtonY : 0.89;
  const source = [
    "async page => {",
    PICK_FRAME,
    "  const frame = await pickFrame(page);",
    "  const box = await frame.locator('canvas').first().boundingBox({ timeout: 5000 });",
    "  if (!box) return JSON.stringify({ ok: false, reason: 'no canvas' });",
    `  await page.mouse.click(box.x + box.width / 2, box.y + box.height * ${ratio});`,
    "  return JSON.stringify({ ok: true });",
    "}",
    "",
  ].join("\n");
  return runPageCode(session, source);
}

function safeStatus(session) {
  try {
    return frameEval(session, STATUS_BODY);
  } catch {
    return null;
  }
}

function currentPageUrl(session) {
  try {
    const result = runPageCode(session, "async page => JSON.stringify({ url: page.url() });");
    return result && result.url ? String(result.url) : null;
  } catch {
    return null;
  }
}

function dismissDialogs(session) {
  // 只取消beforeunload，不卸载页面：给保存历史留机会。
  for (let i = 0; i < 2; i += 1) {
    try {
      cli(session, ["dialog-dismiss"]);
    } catch {
      break;
    }
  }
}

const WINDOW_WIDTH = 500;

function applyWindowWidth(session) {
  // 改真实浏览器窗体宽度（不是 setViewportSize 模拟视口，后者不会改变外层窗口）。
  const result = runPageCode(session, [
    "async page => {",
    `  const width = ${WINDOW_WIDTH};`,
    "  const cdp = await page.context().newCDPSession(page);",
    "  try {",
    "    let info = await cdp.send('Browser.getWindowForTarget');",
    "    if (info.bounds.windowState && info.bounds.windowState !== 'normal') {",
    "      await cdp.send('Browser.setWindowBounds', { windowId: info.windowId, bounds: { windowState: 'normal' } });",
    "      await page.waitForTimeout(200);",
    "      info = await cdp.send('Browser.getWindowForTarget');",
    "    }",
    "    const bounds = Object.assign({}, info.bounds, { width, windowState: 'normal' });",
    "    await cdp.send('Browser.setWindowBounds', { windowId: info.windowId, bounds });",
    "    await page.waitForTimeout(200);",
    "    const after = await cdp.send('Browser.getWindowForTarget');",
    "    return JSON.stringify({ width: after.bounds.width, height: after.bounds.height, windowState: after.bounds.windowState });",
    "  } finally {",
    "    await cdp.detach().catch(() => {});",
    "  }",
    "}",
    "",
  ].join("\n"));
  return result;
}

function openPage(session, url) {
  cli(session, ["open", "--headed", url]);
  return applyWindowWidth(session);
}

function dismissAllDialogs(session) {
  // beforeunload 弹窗会挡住 run-code 和普通 reload；先 dismiss 保住页面。
  for (let i = 0; i < 2; i += 1) {
    try {
      cli(session, ["dialog-dismiss"]);
    } catch {
      break;
    }
  }
}

function reloadSession(session, url) {
  dismissAllDialogs(session);
  let target = url;
  if (!target) {
    target = currentPageUrl(session);
  }
  if (!target) {
    throw new Error("刷新页面失败，且没有记录页面 URL 可用于重新打开");
  }
  logSafe(`关闭页面并重新打开 ${target}`);
  // beforeunload 弹窗无法可靠地通过页面内 dialog handler 处理；
  // 此时数据已收好/保存，关闭页面不会触发确认框，再开新标签最稳。
  try {
    cli(session, ["close"]);
  } catch {
    // 会话可能已断开，继续尝试 open
  }
  try {
    openPage(session, target);
  } catch (error) {
    try {
      cli(session, ["close"]);
    } catch {
      // 忽略
    }
    try {
      openPage(session, target);
    } catch (openError) {
      throw new Error(`重新打开页面失败: ${openError.message}`);
    }
  }
  try {
    runPageCode(session, "async page => { await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {}); return JSON.stringify({ ok: true }); }");
  } catch {
    // 页面仍在加载时交给调用方的 waitForGameReady 继续等待。
  }
}

// 汇报统一用北京时间（UTC+8），不要输出带 Z 的 UTC 时间，也不额外显示时区后缀。
function bjStamp(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 19).replace("T", " ");
}

function logSafe(message) {
  console.error(`[farm ${bjStamp()}] ${message}`);
}

function localGroupIds(outBase) {
  const target = path.resolve(outBase);
  const ext = path.extname(target);
  const base = target.slice(0, target.length - ext.length);
  const dir = path.dirname(base);
  const prefix = path.basename(base);
  const ids = new Set();
  if (!existsSync(dir)) return ids;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${esc(prefix)}(?:-\\d+)?${esc(ext)}$`);
  for (const name of readdirSync(dir)) {
    if (!re.test(name)) continue;
    try {
      const json = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      for (const group of json.groups || []) ids.add(String(group.tid));
    } catch {
      // 损坏或正在写的文件跳过
    }
  }
  return ids;
}

function memoryGroupIds(session) {
  try {
    const ids = frameEval(session, `
      const store = window.__ELEE_REC && window.__ELEE_REC.harvestStore ? window.__ELEE_REC.harvestStore() : null;
      return store ? store.groups.map(function (group) { return String(group.tid); }) : [];
    `);
    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    return new Set();
  }
}

function combinedProgress(session, outBase, total) {
  const local = localGroupIds(outBase);
  const memory = memoryGroupIds(session);
  const unique = new Set(local);
  for (const id of memory) unique.add(id);
  return { local: local.size, memory: memory.size, unique: unique.size, total };
}

function dumpStore(session, outBase, chunk = 200) {
  const target = nextDumpPath(path.resolve(outBase));
  const meta = frameEval(session, `
    const store = window.__ELEE_REC.harvestStore();
    return { gid: store.gid, capturedAt: store.capturedAt, counts: store.counts, summaryBc: store.summaryBc, verify: store.verify };
  `);
  const groups = [];
  for (let from = 0; ; from += chunk) {
    const slice = frameEval(session, `
      const store = window.__ELEE_REC.harvestStore();
      return store.groups.slice(${from}, ${from + chunk});
    `);
    groups.push(...slice);
    if (slice.length < chunk) break;
  }
  writeFileSync(target, `${JSON.stringify({ ...meta, groups }, null, 2)}\n`, "utf8");
  console.error(`harvest: ${groups.length} 局 / ${meta.counts.bets} 行 -> ${target}`);
  return { target, groups: groups.length, bets: meta.counts.bets, meta };
}

function frameEval(session, body) {
  const expression = `(async () => {\n${body}\n})()`;
  const source = [
    "async page => {",
    PICK_FRAME,
    "  const frame = await pickFrame(page);",
    `  return JSON.stringify(await frame.evaluate(${JSON.stringify(expression)}));`,
    "}",
    "",
  ].join("\n");
  const dir = mkdtempSync(path.join(tmpdir(), "slot-autospin-"));
  const file = path.join(dir, "code.js");
  writeFileSync(file, source, "utf8");
  const raw = cli(session, ["--raw", "run-code", "--filename", file]).trim();
  try {
    const once = JSON.parse(raw);
    return typeof once === "string" ? JSON.parse(once) : once;
  } catch {
    throw new Error(`run-code did not return JSON: ${raw.slice(0, 400)}`);
  }
}

// --- commands ------------------------------------------------------------------------------

function cmdOpen(args) {
  const session = valueOf(args, "--session");
  const url = positionals(args)[0];
  if (!url) throw new Error("open 需要 URL: open <url>");
  const windowSize = openPage(session, url);
  return { url, window: windowSize };
}

const STATUS_BODY = `
  const rec = window.__ELEE_REC;
  if (!rec) return { injected: false };
  const s = rec.autospinState();
  const store = rec.harvestStore();
  const cov = typeof rec.coverage === "function" ? rec.coverage() : null;
  // 无头会被设备检测挡下:页面卡在加载、面板也看不见,所以直接报出来。
  const headless = /HeadlessChrome/.test(navigator.userAgent) || navigator.webdriver === true;
  return {
    injected: true,
    headless: headless,
    url: s.url,
    rounds: s.rounds,
    records: s.records,
    spins: s.spins,
    chargedSpins: s.chargedSpins,
    freeRecords: s.freeRecords,
    running: s.running,
    stop: s.stopReason || null,
    errorCode: s.lastErrorCode || null,
    errors: (s.errors || []).slice(-3),
    lastError: s.lastError || null,
    hasSpinTypes: !!(s.hasReqType && s.hasResType),
    hasBonusReqType: !!s.hasBonusReqType,
    bonusUrl: s.bonusUrl || null,
    pendingPick: !!s.pendingPick,
    pft: s.pickFeatureType,
    pickMode: s.pickMode || "random",
    picks: s.picks || 0,
    lastPick: s.lastPick === undefined ? null : s.lastPick,
    harvested: { groups: store.counts.groups, bets: store.counts.bets },
    coverage: cov && {
      spun: cov.spun, stored: cov.stored, missing: cov.missing,
      pending: cov.pending, lost: cov.lost, missingSids: cov.missingSids,
    },
  };
`;

function cmdInject(args) {
  const session = valueOf(args, "--session");
  const picked = pickRecorder(args, session);
  const recorder = picked.recorder;
  const source = readFileSync(recorder, "utf8");
  const b64 = Buffer.from(source, "utf8").toString("base64");
  const recorderName = path.relative(process.cwd(), recorder) || recorder;
  const configPath = path.join(SCRIPT_DIR, "msg-recorder-config.json");
  const allConfigs = JSON.parse(readFileSync(configPath, "utf8"));
  const recorderConfig = allConfigs[picked.gid] || allConfigs.default || {};
  // Decode as UTF-8 before `new Function`: atob yields a latin1 byte-string, so feeding it
  // straight to Function turns every Chinese panel label into mojibake.
  const body = `
    const previous = window.__ELEE_REC;
    // 热替换前必须先停下旧实例的挂机:它的循环活在旧闭包里,替换后照样发请求,
    // 但记录已经被新实例接管(令牌失效),那几把就是永久空洞。
    let priorStopped = false;
    if (previous && previous.autospinState && previous.autospinState().running) {
      previous.autospinStop();
      priorStopped = true;
    }
    const seed = previous && previous.handover ? previous.handover() : null;
    const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
    const code = new TextDecoder("utf-8").decode(bytes);
    window.__ELEE_REC_CONFIG = ${JSON.stringify(recorderConfig)};
    new Function(code)();
    const rec = window.__ELEE_REC;
    if (seed) rec.restore(seed);
    const s = rec.autospinState();
    return {
      injected: true,
      api: Object.keys(rec),
      hasSpinTypes: !!(s.hasReqType && s.hasResType),
      hasBonusReqType: !!s.hasBonusReqType,
      pendingPick: !!s.pendingPick,
      rounds: s.rounds,
      spins: s.spins,
      harvested: rec.harvestStore().counts.groups,
      recorder: ${JSON.stringify(recorderName)},
      gid: ${JSON.stringify(picked.gid)},
      stoppedPrevious: priorStopped,
      panel: (document.getElementById("elec-msg-recorder-controls") || {}).innerText || null,
    };
  `;
  return frameEval(session, body);
}

function cmdStatus(args) {
  const status = frameEval(valueOf(args, "--session"), STATUS_BODY);
  warnHeadless(status);
  return status;
}

function warnHeadless(status) {
  if (status && status.headless) {
    console.error("警告: 当前会话是无头模式。挂机必须 headed(open-url 默认就是),无头看不到面板、也容易被设备检测卡住");
  }
}

function cmdStart(args) {
  const session = valueOf(args, "--session");
  const count = numberArg(args, "--count", 20000);
  const rounds = numberArg(args, "--rounds", 1);
  const harvest = numberArg(args, "--harvest", 0);
  const pauseMs = numberArg(args, "--pause-ms", 200);
  const delayMs = numberArg(args, "--delay-ms", 200);
  const gid = detectGameId(session);
  const gameConf = readGameConfig(gid);
  const rows = numberArg(args, "--rows", typeof gameConf.harvestRows === "number" ? gameConf.harvestRows : null);
  const harvestDelay = numberArg(args, "--harvest-delay", null);
  const pftRaw = valueOf(args, "--pft");
  if (pftRaw !== null && pftRaw !== "random") assertPickArg(pftRaw, gid);
  const keep = args.includes("--keep");
  const body = `
    const rec = window.__ELEE_REC;
    if (!rec) return { started: false, reason: "未注入记录器:先跑 inject" };
    const before = rec.autospinState();
    if (before.running) return { started: false, reason: "autospin 已经在跑" };
    if (!before.hasReqType || !before.hasResType) {
      return { started: false, reason: "还没抓到 Spin 请求/响应类型:先在游戏里转一把" };
    }
    if (!${keep}) rec.clear();
    rec.autospin({
      count: ${count},
      maxRounds: ${rounds},
      maxHarvest: ${harvest},
      harvestPauseMs: ${pauseMs},
      delayMs: ${delayMs},
      harvestRows: ${rows === null ? "undefined" : rows},
      harvestDelayMs: ${harvestDelay === null ? "undefined" : harvestDelay},
      pft: ${pftRaw === null ? "undefined" : (pftRaw === "random" ? JSON.stringify("random") : Number(pftRaw))},
      retries: 5,
      retryDelayMs: 3000,
    }).catch((error) => {
      window.__ELEE_REC_LAST_ERROR = String((error && error.message) || error);
      console.error("[autospin] 挂机失败", error);
    });
    const s = rec.autospinState();
    return {
      started: true, rounds: s.rounds, spins: s.spins, maxRounds: s.maxRounds, maxHarvest: s.maxHarvest,
      pft: s.pickMode === "random" ? "random" : s.pickFeatureType,
    };
  `;
  return frameEval(session, body);
}

function cmdStop(args) {
  const session = valueOf(args, "--session");
  frameEval(session, `
    window.__ELEE_REC.autospinStop();
    return { stopped: true };
  `);
  // running 要等手上那一把回来才翻,轮询到它落地为止,别把「还在收尾」当失败。
  let state = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    state = frameEval(session, STATUS_BODY);
    if (!state.running) break;
    spawnSync("sleep", ["0.5"]);
  }
  return {
    running: state.running,
    rounds: state.rounds,
    spins: state.spins,
    harvested: state.harvested ? state.harvested.groups : 0,
    stop: state.stop,
    errorCode: state.errorCode,
  };
}

function cmdClear(args) {
  return frameEval(valueOf(args, "--session"), `
    const rec = window.__ELEE_REC;
    rec.clear();
    const s = rec.autospinState();
    return { rounds: s.rounds, spins: s.spins, records: s.records, harvested: rec.harvestStore().counts.groups };
  `);
}

function cmdHarvest(args) {
  const retries = numberArg(args, "--retries", 5);
  const retryDelayMs = numberArg(args, "--retry-ms", 3000);
  return frameEval(valueOf(args, "--session"), `
    const rec = window.__ELEE_REC;
    const result = await rec.harvest({ retries: ${retries}, retryDelayMs: ${retryDelayMs} });
    return { complete: result.complete, attempts: result.attempts, groups: result.rounds, verify: result.verify };
  `);
}

function nextDumpPath(target) {
  const ext = path.extname(target);
  let base = target.slice(0, target.length - ext.length);
  // 始终输出递增序号：-1、-2、-3……不覆盖旧文件；日期后缀不当序号处理。
  if (/-\d+$/.test(base) && !/-\d{4}-\d{2}-\d{2}$/.test(base)) {
    base = base.replace(/-\d+$/, "");
  }
  let seq = 1;
  while (existsSync(`${base}-${seq}${ext}`)) seq += 1;
  return `${base}-${seq}${ext}`;
}

function cmdDump(args) {
  const session = valueOf(args, "--session");
  const out = positionals(args)[0];
  if (!out) throw new Error("dump 需要输出路径: dump <out.json>");
  const chunk = numberArg(args, "--chunk", 200);
  const kind = valueOf(args, "--kind") || "store";

  if (kind === "messages") {
    const target = nextDumpPath(path.resolve(out));
    const payload = frameEval(session, "return window.__ELEE_REC.json();");
    writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    console.error(`messages: ${(payload.messages || []).length} 条 -> ${target}`);
    return;
  }

  // The store can be tens of MB, so it is pulled in slices. Each slice re-reads it from the page;
  // safe while the run is stopped, and tolerant of a moving tail while it is not.
  return dumpStore(session, out, chunk);
}

async function prepareFarmSession(session, injectArgs, log) {
  applyWindowWidth(session);
  await waitForGameReady(session);
  let st = safeStatus(session);
  if (!st || !st.injected) {
    cmdInject(injectArgs);
    st = safeStatus(session);
  }
  if (st && st.hasSpinTypes) return st;

  // cc 出现不代表资源已加载完/开始按钮已出现；在超时内交替尝试点开始和转轴。
  const deadline = Date.now() + 120000;
  let tries = 0;
  let lastStartLog = 0;
  while (Date.now() < deadline) {
    let clickedStart = false;
    try {
      const started = clickStartButton(session);
      if (started && started.clicked) {
        clickedStart = true;
        if (Date.now() - lastStartLog > 15000) {
          lastStartLog = Date.now();
          log("点击开始按钮进入游戏");
        }
        await sleep(3000);
      }
    } catch (error) {
      if (Date.now() - lastStartLog > 15000) {
        lastStartLog = Date.now();
        log(`点击开始按钮失败: ${error.message}`);
      }
    }
    tries += 1;
    if (!clickedStart || tries === 1) {
      log(`手动点一次转轴，让记录器识别 Spin 类型 (${tries})`);
    }
    try {
      clickSpin(session);
    } catch (error) {
      log(`点击转轴失败: ${error.message}`);
    }
    for (let i = 0; i < 8; i += 1) {
      await sleep(500);
      st = safeStatus(session);
      if (st && st.hasSpinTypes) return st;
    }
    await sleep(1000);
  }
  throw new Error("没能抓到 Spin 请求/响应类型：会话可能已失效，需要刷新后重试");
}

async function cmdFarm(args) {
  const session = valueOf(args, "--session");
  const targetRounds = Math.max(1, Math.floor(numberArg(args, "--rounds", 1)));
  const maxHarvest = numberArg(args, "--harvest", 0);
  const maxRestarts = Math.max(0, Math.floor(numberArg(args, "--max-restarts", 6)));
  const interval = numberArg(args, "--interval", 2);
  const checkSeconds = Math.max(5, numberArg(args, "--check-seconds", 60));
  const stallSeconds = Math.max(30, numberArg(args, "--stall-seconds", 120));
  const reportSeconds = Math.max(10, numberArg(args, "--report-seconds", 300));
  const totalTarget = Math.max(1, Math.floor(numberArg(args, "--total", 10000)));
  const pauseMs = numberArg(args, "--pause-ms", 200);
  const delayMs = numberArg(args, "--delay-ms", 200);
  const rows = numberArg(args, "--rows", null);
  const harvestDelay = numberArg(args, "--harvest-delay", null);
  const pftRaw = valueOf(args, "--pft");
  const chunk = numberArg(args, "--chunk", 200);
  const gid = detectGameId(session);
  if (pftRaw !== null && pftRaw !== "random") assertPickArg(pftRaw, gid);
  const outArg = valueOf(args, "--out") || path.join("slots", "testData", `${gid || "game"}.json`);
  const outBase = path.resolve(outArg);
  const log = (message) => console.log(`[farm ${bjStamp()}] ${message}`);
  let completed = 0;
  let restarts = 0;
  let dumpedGroups = 0;
  const savedFiles = [];
  let lastStatus = null;
  let prepared = false;
  let pageUrl = valueOf(args, "--url") || currentPageUrl(session);

  while (completed < targetRounds || dumpedGroups < 1) {
    if (!prepared) {
      try {
        await prepareFarmSession(session, args, log);
        prepared = true;
      } catch (error) {
        log(`准备会话失败: ${error.message}`);
        if (restarts >= maxRestarts) throw error;
        restarts += 1;
        log(`刷新页面后重试 (${restarts}/${maxRestarts})`);
        try {
          reloadSession(session, pageUrl);
        } catch (reloadError) {
          log(`刷新失败: ${reloadError.message}`);
        }
        await sleep(Math.min(10000, 2000 * restarts));
        continue;
      }
    }

    const remaining = Math.max(1, targetRounds - completed);
    const startArgs = [
      "--session", session,
      "--rounds", String(remaining),
      "--harvest", String(maxHarvest),
      "--count", String(Math.max(20000, remaining * 50)),
      "--pause-ms", String(pauseMs),
      "--delay-ms", String(delayMs),
    ];
    if (rows !== null) startArgs.push("--rows", String(rows));
    if (harvestDelay !== null) startArgs.push("--harvest-delay", String(harvestDelay));
    if (pftRaw !== null) startArgs.push("--pft", String(pftRaw));
    log(`开始挂机：目标 ${targetRounds} 局，本轮还需 ${remaining} 局`);
    let started;
    try {
      started = cmdStart(startArgs);
    } catch (error) {
      started = { started: false, reason: `启动异常: ${error.message}` };
    }
    if (!started.started) {
      log(`启动挂机失败: ${started.reason}`);
      prepared = false;
      if (restarts >= maxRestarts) throw new Error(`启动挂机失败: ${started.reason}`);
      restarts += 1;
      try {
        reloadSession(session, pageUrl);
      } catch (error) {
        log(`刷新失败: ${error.message}`);
      }
      await sleep(Math.min(10000, 2000 * restarts));
      continue;
    }

    let sessionStatus = null;
    let lastPrint = 0;
    let lastCheck = 0;
    let lastReport = 0;
    let lastProgress = "";
    let lastProgressAt = Date.now();
    for (;;) {
      await sleep(interval * 1000);
      const s = safeStatus(session);
      if (!s || !s.injected) {
        log("页面记录器丢失，准备刷新恢复");
        break;
      }
      sessionStatus = s;
      const groups = s.harvested ? s.harvested.groups : 0;
      const progressKey = `${s.rounds || 0}|${s.spins || 0}|${groups}|${s.pendingPick ? 1 : 0}|${s.picks || 0}`;
      if (progressKey !== lastProgress) {
        lastProgress = progressKey;
        lastProgressAt = Date.now();
      }
      if (Date.now() - lastReport >= reportSeconds * 1000) {
        lastReport = Date.now();
        const progress = combinedProgress(session, outBase, totalTarget);
        log(`进度汇报(${Math.round(reportSeconds / 60)}分钟)：${progress.unique}/${progress.total} 局（本地 ${progress.local} + 内存 ${progress.memory}，去重后 ${progress.unique}）`
          + (s.errorCode ? ` · 错误: ${s.errorCode}` : ""));
      }
      if (Date.now() - lastCheck >= checkSeconds * 1000) {
        lastCheck = Date.now();
        log(`定时检查(${checkSeconds}s)：${completed + (s.rounds || 0)}/${targetRounds} 局 · spin ${s.spins || 0} · 历史 ${groups}`
          + ` · ${s.running ? "running" : "stopped"} · 无进展 ${Math.round((Date.now() - lastProgressAt) / 1000)}s`
          + (s.stop ? ` · 停止: ${s.stop}` : "")
          + (s.errorCode ? ` · 错误: ${s.errorCode}` : ""));
      }
      if (s.running && Date.now() - lastProgressAt >= stallSeconds * 1000) {
        log(`检测到卡住：${stallSeconds}s 无进度，立即停止并刷新恢复`);
        try {
          frameEval(session, "if (window.__ELEE_REC) window.__ELEE_REC.autospinStop(); return { stopped: true };");
        } catch {
          // 页面已经无响应，直接走保存/刷新流程。
        }
        break;
      }
      if (Date.now() - lastPrint >= 10000) {
        log(`进度 ${completed + (s.rounds || 0)}/${targetRounds} 局 · spin ${s.spins || 0} · 历史 ${groups}`
          + (s.stop ? ` · 停止: ${s.stop}` : "")
          + (s.errorCode ? ` · 错误: ${s.errorCode}` : ""));
        lastPrint = Date.now();
      }
      if (!s.running) break;
    }

    if (!sessionStatus) {
      dismissDialogs(session);
      const recovered = safeStatus(session);
      if (recovered && recovered.injected) {
        sessionStatus = recovered;
        log("清理弹窗后恢复页面状态");
      }
    }
    if (sessionStatus && sessionStatus.injected) {
      pageUrl = currentPageUrl(session) || pageUrl;
    }
    const sessionRounds = sessionStatus ? Number(sessionStatus.rounds) || 0 : 0;
    lastStatus = sessionStatus;
    const stopReason = sessionStatus ? (sessionStatus.stop || "") : "页面状态丢失";
    log(`本轮结束：+${sessionRounds} 局，停止原因: ${stopReason || "未知"}`);

    let savedThisRound = false;
    if (sessionStatus && sessionStatus.injected) {
      const abnormalStop = !sessionStatus.running
        && !!(sessionStatus.stop || sessionStatus.errorCode || sessionStatus.lastError)
        && !/局数已满|记录已满/.test(sessionStatus.stop || "");
      if (abnormalStop) {
        const blob = [
          sessionStatus.stop,
          sessionStatus.errorCode,
          sessionStatus.lastError,
          ...((sessionStatus.errors || []).map((item) => (item && item.message) || "")),
        ].join(" ");
        const label = /jwt|token|unauthor|401|过期|expired|verify/i.test(blob)
          ? "JWT/会话过期"
          : "服务器/网络错误";
        log(`健康检查发现 ${label}，先收历史并保存数据，再刷新重载`);
      }
      dismissDialogs(session);
      try {
        const harvested = cmdHarvest([
          "--session", session,
          "--retries", abnormalStop ? "1" : "5",
          "--retry-ms", abnormalStop ? "0" : "3000",
        ]);
        log(`收历史：${harvested.groups} 局，complete=${harvested.complete}`);
      } catch (error) {
        log(`收历史失败，继续保存已有历史: ${error.message}`);
      }
      try {
        const dumped = dumpStore(session, outBase, chunk);
        if (dumped.groups > 0) {
          savedThisRound = true;
          dumpedGroups = Math.max(dumpedGroups, dumped.groups);
          savedFiles.push(dumped.target);
          log(`已保存 ${dumped.groups} 局 / ${dumped.bets} 行 -> ${dumped.target}`);
        } else {
          log("历史库为空，未保存");
        }
      } catch (error) {
        log(`保存失败: ${error.message}`);
      }
    }

    if (savedThisRound) {
      completed += sessionRounds;
      log(`本轮 ${sessionRounds} 局已落盘，累计 ${completed}/${targetRounds} 局`);
    } else if (sessionRounds > 0) {
      log(`本轮 ${sessionRounds} 局未落盘，不计入目标，刷新后重新挂机`);
    }

    if (completed >= targetRounds && dumpedGroups >= 1) break;

    if (restarts >= maxRestarts) {
      throw new Error(`刷新重试次数已用完 (${maxRestarts})，最后停止原因: ${stopReason || "未知"}`);
    }
    restarts += 1;
    prepared = false;
    log(`服务器错误/异常停止，刷新页面继续挂机 (${restarts}/${maxRestarts})`);
    try {
      reloadSession(session, pageUrl);
    } catch (error) {
      log(`刷新失败: ${error.message}`);
    }
    await sleep(Math.min(10000, 2000 * restarts));
  }

  return {
    completedRounds: completed,
    targetRounds,
    restarts,
    groups: dumpedGroups,
    savedFiles,
    stop: lastStatus ? lastStatus.stop : null,
    errorCode: lastStatus ? lastStatus.errorCode : null,
  };
}

async function cmdMonitor(args) {
  const session = valueOf(args, "--session");
  const interval = Math.max(1, numberArg(args, "--interval", 300));
  const total = Math.max(1, Math.floor(numberArg(args, "--total", 10000)));
  const gid = detectGameId(session);
  const outArg = valueOf(args, "--out") || path.join("slots", "testData", `${gid || "game"}.json`);
  const outBase = path.resolve(outArg);
  const once = args.includes("--once");
  for (;;) {
    const progress = combinedProgress(session, outBase, total);
    let statusText = "";
    try {
      const st = safeStatus(session);
      if (st) {
        statusText = ` · ${st.running ? "running" : "stopped"}`
          + (st.stop ? `(${st.stop})` : "")
          + (st.errorCode ? ` · 错误:${st.errorCode}` : "");
        if (!st.running || st.stop || st.errorCode) {
          console.log(`[monitor ${bjStamp()}] 警告：挂机未在运行` + (st.stop ? ` · 停止:${st.stop}` : "") + (st.errorCode ? ` · 错误:${st.errorCode}` : ""));
        }
      }
    } catch {
      // 页面不可读时仍汇报本地文件进度
    }
    console.log(`[monitor ${bjStamp()}] 进度 ${progress.unique}/${progress.total} 局（本地 ${progress.local} + 内存 ${progress.memory}，去重后 ${progress.unique}）${statusText}`);
    if (once) return progress;
    await sleep(interval * 1000);
  }
}

async function cmdWatch(args) {
  const session = valueOf(args, "--session");
  const target = numberArg(args, "--rounds", 10000);
  const interval = numberArg(args, "--interval", 10);
  for (;;) {
    const status = frameEval(session, STATUS_BODY);
    warnHeadless(status);
    const cov = status.coverage || {};
    console.log(
      `${bjStamp()} 局 ${status.rounds}/${target} · spin ${status.spins} · `
      + `记录 ${(status.harvested || {}).groups} · 待收 ${cov.missing ?? "?"} · 缺 ${cov.lost ?? "?"}`
      + (status.errorCode ? ` · 错误 ${status.errorCode}` : "")
      + (status.stop ? ` · 已停 ${status.stop}` : ""),
    );
    if (!status.running || status.rounds >= target || status.stop) return;
    await new Promise(resolve => setTimeout(resolve, interval * 1000));
  }
}

// --- entry ---------------------------------------------------------------------------------

const HANDLERS = {
  open: cmdOpen,
  inject: cmdInject,
  status: cmdStatus,
  start: cmdStart,
  stop: cmdStop,
  clear: cmdClear,
  harvest: cmdHarvest,
  dump: cmdDump,
  watch: cmdWatch,
  monitor: cmdMonitor,
  farm: cmdFarm,
};

const [, , command, ...args] = process.argv;
if (!command || command === "--help" || command === "-h") {
  console.error(USAGE);
  process.exit(command ? 0 : 2);
}

const handler = HANDLERS[command];
if (!handler) {
  console.error(`未知命令 ${command}\n\n${USAGE}`);
  process.exit(2);
}

try {
  const result = await handler(args);
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(`${command} 失败: ${error?.message || error}`);
  process.exit(1);
}
