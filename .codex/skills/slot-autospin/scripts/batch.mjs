#!/usr/bin/env bun
// 批量采集调度器：按 CSV 队列维持固定并发游戏，每个游戏采满 --total 条唯一局后
// 写回 CSV status=DONE 并关闭该浏览器会话，再自动补下一个排队游戏。
// 批量健康检查、定时汇报、独立 monitor 子命令都在本文件里，不改单个 autospin 脚本。

import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);
const AUTOSPIN = path.join(SCRIPT_DIR, "autospin.mjs");
const RECORDER_CONFIG = path.join(SCRIPT_DIR, "msg-recorder-config.json");
const BUN = process.versions.bun ? process.execPath : "bun";

const VALUE_FLAGS = new Set([
  "--csv", "--out-dir", "--logs-dir", "--total", "--concurrency", "--start-gid",
  "--exclude", "--url-template", "--url-session", "--session-prefix",
  "--check-seconds", "--report-seconds", "--stall-seconds", "--farm-check-seconds",
  "--farm-report-seconds", "--max-restarts", "--rows", "--rows-map", "--pft",
  "--interval", "--retry-delay", "--hang-seconds", "--name", "--login-interval", "--login-fail-skip",
]);
const BOOL_FLAGS = new Set(["--once"]);

const USAGE = `Usage: bun ./.codex/skills/slot-autospin/scripts/batch.mjs [run|monitor] [options]

  run                         批量采集（默认命令）：并发跑多个游戏，采满后标 DONE、关会话、补下一个
  monitor                     批量进度 + 健康汇报（--once 只报一次；--interval S 循环定时汇报）

  --csv <path>                CSV 队列（默认 slots/testData/elec_game_names.csv）
  --out-dir <dir>             dump 输出目录（默认 slots/testData），文件按 <gid>-N.json 递增
  --logs-dir <dir>            批量日志/状态目录（默认 slots/testData/batch-logs）
  --total <N>                 每个游戏目标唯一局数（默认 10000）
  --concurrency <N>           同时采集的游戏数（默认 5）
  --start-gid <gid>           从 CSV 中该游戏开始往后采（默认 65）
  --exclude <gid,gid>         不采的编号（默认 24,48,54,60）
  --url-template <url>        游戏 URL 模板，含 {gid} 或任一 /<gid>/index.html
  --url-session <session>     从已打开会话读取页面 URL 当模板
  --session-prefix <prefix>   浏览器会话名 = <prefix><gid>（默认 spin）
  --check-seconds <S>         批量健康检查间隔（默认 60）
  --report-seconds <S>        批量定时汇报间隔（默认 300）
  --stall-seconds <S>         传给单游戏 farm 的卡住恢复阈值（默认 120）
  --hang-seconds <S>          子进程多久无任何日志判定卡死并重启（默认 300）
  --farm-report-seconds <S>   传给单游戏 farm 的进度汇报间隔（默认 60）
  --max-restarts <N>          传给单游戏 farm 的刷新重试次数（默认 20）
  --retry-delay <S>           子进程失败/无明显进展后的重试基础间隔（默认 30）
  --rows <N>                 传给 farm 的收历史行阈值（默认按记录器配置）
  --rows-map <gid=N,gid=N>   按游戏覆盖收历史行阈值（也读 msg-recorder-config 的 harvestRows）
  --pft <VALUE|random>        传给 farm 的特殊玩法档位
  --interval <S>              monitor 循环间隔（默认 300）
  --login-interval <S>        新开/重开页面登录的最小间隔秒数（默认 15，避免并发登录被拒）
  --login-fail-skip <N>       连续 N 次健康检查都登录失败后跳过该游戏并写 CSV 原因（默认 2；0=不自动跳过）
  --once                      monitor 只汇报一次
`;

function parseArgs(argv) {
  const raw = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      if (VALUE_FLAGS.has(arg)) {
        if (i + 1 >= argv.length) throw new Error(`${arg} 需要一个值`);
        raw[arg.slice(2)] = argv[++i];
      } else if (BOOL_FLAGS.has(arg)) {
        raw[arg.slice(2)] = true;
      } else {
        throw new Error(`未知参数 ${arg}`);
      }
    } else {
      positionals.push(arg);
    }
  }
  const command = positionals[0] || "run";
  if (!["run", "monitor"].includes(command)) {
    throw new Error(`未知命令 ${command}\n\n${USAGE}`);
  }
  const num = (name, fallback) => {
    const v = raw[name];
    if (v === undefined || v === null || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`--${name} 需要数字，收到 ${v}`);
    return n;
  };
  const rowsMap = {};
  if (raw["rows-map"]) {
    for (const part of String(raw["rows-map"]).split(",")) {
      const [gid, rows] = part.split("=").map((s) => s.trim());
      if (!gid || !rows) continue;
      const n = Number(rows);
      if (!Number.isFinite(n)) throw new Error(`--rows-map 里 ${part} 不是数字`);
      rowsMap[gid] = n;
    }
  }
  const excludeRaw = raw.exclude !== undefined ? raw.exclude : "24,48,54,60";
  const exclude = new Set(
    String(excludeRaw).split(",").map((s) => s.trim()).filter(Boolean),
  );
  const cfg = {
    command,
    loginInterval: Math.max(0, num("login-interval", 15)),
    loginFailSkip: Math.max(0, Math.floor(num("login-fail-skip", 2))),
    csv: path.resolve(raw.csv || "slots/testData/elec_game_names.csv"),
    outDir: path.resolve(raw["out-dir"] || "slots/testData"),
    logsDir: path.resolve(raw["logs-dir"] || "slots/testData/batch-logs"),
    total: Math.max(1, Math.floor(num("total", 10000))),
    concurrency: Math.max(1, Math.floor(num("concurrency", 5))),
    startGid: raw["start-gid"] !== undefined ? String(raw["start-gid"]).trim() : "65",
    exclude,
    urlTemplate: raw["url-template"] || null,
    urlSession: raw["url-session"] || null,
    sessionPrefix: raw["session-prefix"] || "spin",
    checkSeconds: Math.max(5, num("check-seconds", 60)),
    reportSeconds: Math.max(10, num("report-seconds", 300)),
    stallSeconds: Math.max(30, num("stall-seconds", 120)),
    farmCheckSeconds: Math.max(5, num("farm-check-seconds", 60)),
    farmReportSeconds: Math.max(10, num("farm-report-seconds", 60)),
    hangSeconds: Math.max(60, num("hang-seconds", 300)),
    maxRestarts: Math.max(0, Math.floor(num("max-restarts", 20))),
    retryDelay: Math.max(1, num("retry-delay", 30)),
    rows: raw.rows !== undefined ? num("rows", null) : null,
    rowsMap,
    pft: raw.pft !== undefined ? String(raw.pft) : null,
    interval: Math.max(1, num("interval", 300)),
    once: !!raw.once,
  };
  return cfg;
}

function bjStamp(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 19).replace("T", " ");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message) {
  console.log(`[batch ${bjStamp()}] ${message}`);
}

function truncate(text, max = 400) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, file);
}

// --- CSV ------------------------------------------------------------------------------------

function parseCsv(csvPath) {
  const raw = readFileSync(csvPath, "utf8");
  const bom = raw.charCodeAt(0) === 0xfeff;
  const text = bom ? raw.slice(1) : raw;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cols = line.split(",");
    rows.push({
      lineIndex: i,
      gid: (cols[0] || "").trim(),
      nameEn: (cols[1] || "").trim(),
      nameZh: (cols[2] || "").trim(),
      status: (cols[3] || "").trim(),
      reason: (cols[4] || "").trim(),
    });
  }
  return { raw, bom, newline, rows };
}

function selectTaskRows(csvPath, startGid, exclude) {
  const { rows } = parseCsv(csvPath);
  let startIndex = 0;
  if (startGid !== null && startGid !== undefined && startGid !== "") {
    const idx = rows.findIndex((r) => r.gid === String(startGid));
    if (idx >= 0) startIndex = idx;
    else {
      const num = Number(startGid);
      if (Number.isFinite(num)) startIndex = rows.findIndex((r) => Number(r.gid) >= num);
      if (startIndex < 0) startIndex = rows.length;
    }
  }
  const after = rows.slice(startIndex);
  const skipped = [];
  const tasks = [];
  for (const row of after) {
    if (exclude.has(row.gid)) {
      skipped.push(row);
      continue;
    }
    if (!/^\d+$/.test(row.gid)) {
      skipped.push(row);
      continue;
    }
    tasks.push(row);
  }
  return { allRows: rows, tasks, skipped };
}

function isDoneStatus(status) {
  return /DONE/i.test(status || "");
}

function isSkippedStatus(status) {
  return /SKIP|FAIL/i.test(status || "");
}

function markCsvStatus(csvPath, gid, status, reason) {
  const raw = readFileSync(csvPath, "utf8");
  const bom = raw.charCodeAt(0) === 0xfeff;
  const text = bom ? raw.slice(1) : raw;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  // 写状态时统一补齐第 5 列「原因」，原来 4 列的行也兼容
  if (lines.length > 0) {
    const header = lines[0].split(",");
    while (header.length < 5) header.push(header.length === 4 ? "原因" : "");
    lines[0] = header.join(",");
  }
  let changed = false;
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    const cols = lines[i].split(",");
    if ((cols[0] || "").trim() !== String(gid)) continue;
    const before = lines[i];
    while (cols.length < 5) cols.push("");
    cols[3] = status;
    if (reason !== undefined) {
      cols[4] = String(reason).replace(/,/g, "，").replace(/\s+/g, " ").trim();
    }
    lines[i] = cols.join(",");
    if (lines[i] !== before) changed = true;
  }
  if (!changed) return false;
  atomicWrite(csvPath, `${bom ? "\ufeff" : ""}${lines.join(newline)}`);
  return true;
}

function markCsvDone(csvPath, gid) {
  return markCsvStatus(csvPath, gid, "DONE");
}

function markCsvSkipped(csvPath, gid, reason) {
  return markCsvStatus(csvPath, gid, "SKIP", reason);
}

function csvStatusMap(csvPath) {
  const map = new Map();
  try {
    for (const row of parseCsv(csvPath).rows) map.set(row.gid, row.status);
  } catch {
    // CSV 暂不可读时保持空状态
  }
  return map;
}

// --- dump 去重计数 --------------------------------------------------------------------------

class DumpCounter {
  constructor(outBase) {
    this.base = path.resolve(outBase);
    this.ext = path.extname(this.base);
    this.baseNoExt = this.base.slice(0, this.base.length - this.ext.length);
    this.dir = path.dirname(this.baseNoExt);
    this.prefix = path.basename(this.baseNoExt);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.re = new RegExp(`^${esc(this.prefix)}(?:-\\d+)?${esc(this.ext)}$`);
    this.files = new Map();
    this.ids = new Set();
  }

  refresh() {
    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return this.ids.size;
    }
    const seen = new Set();
    for (const name of names) {
      if (!this.re.test(name)) continue;
      const full = path.join(this.dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      seen.add(full);
      const prev = this.files.get(full);
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) continue;
      try {
        const json = JSON.parse(readFileSync(full, "utf8"));
        const tids = new Set();
        for (const group of json.groups || []) {
          if (group && group.tid !== undefined && group.tid !== null) tids.add(String(group.tid));
        }
        this.files.set(full, { mtimeMs: st.mtimeMs, size: st.size, tids });
      } catch {
        // 文件可能正在写，下次刷新再解析
      }
    }
    for (const full of [...this.files.keys()]) {
      if (!seen.has(full)) this.files.delete(full);
    }
    this.ids = new Set();
    for (const f of this.files.values()) {
      for (const id of f.tids) this.ids.add(id);
    }
    return this.ids.size;
  }
}

// --- 会话 / URL -----------------------------------------------------------------------------

function spawnPlaywright(args, timeoutMs = 30000) {
  return spawnSync("playwright-cli", args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
}

function listSessions() {
  const r = spawnPlaywright(["list"], 20000);
  if (r.status !== 0) return [];
  const names = [];
  for (const line of String(r.stdout || "").split(/\r?\n/)) {
    const m = /^- ([^\s:]+):/.exec(line.trim());
    if (m) names.push(m[1]);
  }
  return names;
}

function readSessionUrl(session) {
  const dir = mkdtempSync(path.join(tmpdir(), "slot-batch-"));
  const file = path.join(dir, "code.js");
  try {
    writeFileSync(file, "async page => JSON.stringify({ url: page.url() })\n", "utf8");
    const r = spawnPlaywright([`-s=${session}`, "--raw", "run-code", "--filename", file], 20000);
    if (r.status !== 0) return null;
    const once = JSON.parse(String(r.stdout || "").trim());
    const obj = typeof once === "string" ? JSON.parse(once) : once;
    return obj && obj.url ? String(obj.url) : null;
  } catch {
    return null;
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

function resolveUrlTemplate(cfg) {
  if (cfg.urlTemplate) return cfg.urlTemplate;
  if (cfg.urlSession) {
    const url = readSessionUrl(cfg.urlSession);
    if (!url) throw new Error(`无法从会话 ${cfg.urlSession} 读取页面 URL`);
    return url;
  }
  for (const session of listSessions()) {
    const url = readSessionUrl(session);
    if (url && /\/\d+\/index\.html/.test(url)) return url;
  }
  throw new Error("没有 --url-template/--url-session，也从现有会话里读不到页面 URL");
}

function urlForGid(template, gid) {
  if (template.includes("{gid}")) return template.replaceAll("{gid}", String(gid));
  if (template.includes("__GID__")) return template.replaceAll("__GID__", String(gid));
  if (/\/\d+\/index\.html/.test(template)) {
    return template.replace(/\/\d+\/index\.html/, `/${gid}/index.html`);
  }
  if (/[?&]gid=\d+/.test(template)) {
    return template.replace(/([?&]gid=)\d+/, `$1${gid}`);
  }
  throw new Error(`URL 模板里找不到可替换的游戏编号: ${template}`);
}

function closeSession(session) {
  try {
    // beforeunload 弹窗会卡住 close；先取消（不要 accept，避免卸载前弹确认框卡住）
    spawnPlaywright([`-s=${session}`, "dialog-dismiss"], 5000);
    spawnPlaywright([`-s=${session}`, "dialog-dismiss"], 5000);
    const r = spawnPlaywright([`-s=${session}`, "close"], 15000);
    return r.status === 0;
  } catch {
    return false;
  }
}

async function closeSessionAsync(session) {
  try {
    await runProcess("playwright-cli", [`-s=${session}`, "dialog-dismiss"], 5000);
    await runProcess("playwright-cli", [`-s=${session}`, "dialog-dismiss"], 5000);
    const r = await runProcess("playwright-cli", [`-s=${session}`, "close"], 10000);
    return !!(r && r.ok);
  } catch {
    return false;
  }
}

function runAutospinSync(args, timeoutMs = 30000) {
  return spawnSync(BUN, [AUTOSPIN, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 128 * 1024 * 1024,
  });
}

function runProcess(cmd, args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let settled = false;
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], cwd: process.cwd(), env: process.env });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({ ok: false, code: null, signal: "TIMEOUT", out, err: `${err}\n超时 ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString("utf8"); });
    child.stderr.on("data", (d) => { err += d.toString("utf8"); });
    child.on("error", (e) => finish({ ok: false, code: null, signal: null, out, err: `${err}${e.message}` }));
    child.on("close", (code, signal) => finish({ ok: code === 0, code, signal, out, err }));
  });
}

// --- 单游戏配置 / 日志解析 ------------------------------------------------------------------

function readRecorderConfig(gid) {
  try {
    const all = JSON.parse(readFileSync(RECORDER_CONFIG, "utf8"));
    return all[String(gid)] || {};
  } catch {
    return {};
  }
}

function parseLogLine(line) {
  const out = {};
  let m = /\] 进度汇报.*?：(\d+)\/(\d+) 局（本地 (\d+) \+ 内存 (\d+)，去重后 (\d+)）/.exec(line);
  if (m) {
    return { type: "report", unique: Number(m[1]), total: Number(m[2]), local: Number(m[3]), memory: Number(m[4]) };
  }
  m = /\] 进度 (\d+)\/(\d+) 局 · spin (\d+) · 历史 (\d+)(.*)$/.exec(line);
  if (m) {
    out.type = "progress";
    out.rounds = Number(m[1]);
    out.target = Number(m[2]);
    out.spins = Number(m[3]);
    out.harvested = Number(m[4]);
    const tail = m[5] || "";
    const stop = /停止: ([^·]+)/.exec(tail);
    if (stop) out.stopReason = stop[1].trim();
    const err = /错误: ([^·]+)/.exec(tail);
    if (err) out.errorCode = err[1].trim();
    return out;
  }
  m = /\] 定时检查\(\d+s\)：(\d+)\/(\d+) 局 · spin (\d+) · 历史 (\d+) · ([^·]+?)(?: · (.*))?$/.exec(line);
  if (m) {
    out.type = "check";
    out.rounds = Number(m[1]);
    out.target = Number(m[2]);
    out.spins = Number(m[3]);
    out.harvested = Number(m[4]);
    out.farmState = m[5].trim();
    const tail = m[6] || "";
    const stop = /停止: ([^·]+)/.exec(tail);
    if (stop) out.stopReason = stop[1].trim();
    const err = /错误: ([^·]+)/.exec(tail);
    if (err) out.errorCode = err[1].trim();
    return out;
  }
  m = /\] 本轮结束：\+(\d+) 局，停止原因: (.*)$/.exec(line);
  if (m) {
    return { type: "roundEnd", added: Number(m[1]), stopReason: m[2].trim() };
  }
  if (/\] 开始挂机：目标/.test(line)) return { type: "start", farmState: "running" };
  if (/\] 检测到卡住/.test(line)) return { type: "stalled" };
  if (/\] 健康检查发现 /.test(line)) return { type: "abnormal" };
  if (/\] 已保存 \d+ 局/.test(line)) return { type: "saved" };
  if (/\] 收历史：/.test(line)) return { type: "harvest" };
  if (/\] 刷新页面|刷新失败|重新打开页面/.test(line)) return { type: "reload" };
  m = /(错误[:：]|失败:|启动挂机失败:)\s*(.*)$/.exec(line);
  if (m) return { type: "error", message: truncate(m[0], 300) };
  return null;
}

function freshParsed(baseLocal) {
  return {
    baseLocal,
    latestReportUnique: null,
    latestRounds: 0,
    latestTarget: null,
    spins: 0,
    harvested: 0,
    farmState: "starting",
    stopReason: null,
    errorCode: null,
    lastError: null,
    lastProgressAt: Date.now(),
  };
}

function applyParsed(parsed, event, now = Date.now()) {
  if (!event) return false;
  switch (event.type) {
    case "report":
      parsed.latestReportUnique = event.unique;
      parsed.lastProgressAt = now;
      return true;
    case "progress":
      parsed.latestRounds = event.rounds;
      parsed.latestTarget = event.target;
      parsed.spins = event.spins;
      parsed.harvested = event.harvested;
      parsed.farmState = event.stopReason ? "stopped" : "running";
      parsed.stopReason = event.stopReason || null;
      parsed.errorCode = event.errorCode || null;
      if (event.errorCode) parsed.lastError = `错误:${event.errorCode}`;
      else if (!event.stopReason) parsed.lastError = null;
      parsed.lastProgressAt = now;
      return true;
    case "check":
      parsed.latestRounds = event.rounds;
      parsed.latestTarget = event.target;
      parsed.spins = event.spins;
      parsed.harvested = event.harvested;
      parsed.farmState = event.farmState || parsed.farmState;
      parsed.stopReason = event.stopReason || null;
      parsed.errorCode = event.errorCode || null;
      if (event.errorCode) parsed.lastError = `错误:${event.errorCode}`;
      else if (event.farmState === "running") parsed.lastError = null;
      return true;
    case "roundEnd":
      parsed.farmState = "stopped";
      parsed.stopReason = event.stopReason || null;
      parsed.lastProgressAt = now;
      return true;
    case "start":
      parsed.farmState = "running";
      parsed.stopReason = null;
      parsed.errorCode = null;
      parsed.lastError = null;
      parsed.lastProgressAt = now;
      return true;
    case "stalled":
      parsed.farmState = "stalled";
      parsed.lastError = "检测到卡住";
      return true;
    case "abnormal":
      parsed.lastError = "健康检查发现异常，收历史后重载";
      return true;
    case "reload":
      parsed.farmState = "reloading";
      return true;
    case "error":
      parsed.lastError = event.message;
      return true;
    default:
      return false;
  }
}

function parseLatestAttemptLog(logFile) {
  let text;
  let mtimeMs = 0;
  try {
    text = readFileSync(logFile, "utf8");
    mtimeMs = statSync(logFile).mtimeMs;
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  let start = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/\] \[[^\]]+\] 开始第 \d+ 次 farm 进程/.test(lines[i])) {
      start = i;
      break;
    }
  }
  const parsed = freshParsed(0);
  parsed.latestReportUnique = null;
  parsed.latestRounds = 0;
  parsed.lastProgressAt = mtimeMs;
  for (let i = start; i < lines.length; i += 1) {
    applyParsed(parsed, parseLogLine(lines[i]), mtimeMs);
  }
  parsed.mtimeMs = mtimeMs;
  return parsed;
}

// --- 状态文件 / 锁 --------------------------------------------------------------------------

function statePath(cfg) {
  return path.join(cfg.logsDir, "state.json");
}

function readState(cfg) {
  try {
    return JSON.parse(readFileSync(statePath(cfg), "utf8"));
  } catch {
    return null;
  }
}

function writeState(runtime) {
  try {
    mkdirSync(runtime.cfg.logsDir, { recursive: true });
    const games = {};
    for (const game of runtime.games) {
      games[game.gid] = {
        gid: game.gid,
        nameZh: game.row.nameZh,
        nameEn: game.row.nameEn,
        session: game.session,
        status: game.status,
        progress: runtime.estimateProgress(game),
        total: runtime.cfg.total,
        attempt: game.attempt || 0,
        childPid: game.childPid || null,
        farmState: game.parsed ? game.parsed.farmState : null,
        stopReason: game.parsed ? game.parsed.stopReason : null,
        errorCode: game.parsed ? game.parsed.errorCode : null,
        lastError: game.lastError || (game.parsed ? game.parsed.lastError : null),
        lastLogAt: game.lastLogAt || null,
        lastProgressAt: game.parsed ? game.parsed.lastProgressAt : null,
        pageAlert: game.pageAlert || null,
        skipReason: game.skipReason || null,
        loginFailCount: game.loginFailCount || 0,
        logFile: game.logFile,
      };
    }
    atomicWrite(statePath(runtime.cfg), `${JSON.stringify({
      pid: process.pid,
      updatedAt: Date.now(),
      csv: runtime.cfg.csv,
      startGid: runtime.cfg.startGid,
      exclude: [...runtime.cfg.exclude],
      total: runtime.cfg.total,
      concurrency: runtime.cfg.concurrency,
      doneCount: runtime.doneCount,
      skippedCount: runtime.skippedCount || 0,
      taskGids: runtime.games.map((g) => g.gid),
      games,
    }, null, 2)}\n`);
  } catch (error) {
    log(`写状态文件失败: ${error.message}`);
  }
}

function acquireLock(cfg) {
  mkdirSync(cfg.logsDir, { recursive: true });
  const lock = path.join(cfg.logsDir, "batch.lock");
  if (existsSync(lock)) {
    const oldPid = Number(readFileSync(lock, "utf8").trim());
    if (oldPid && oldPid !== process.pid) {
      try {
        process.kill(oldPid, 0);
        throw new Error(`已有批量采集进程在运行 (pid=${oldPid})，锁文件 ${lock}`);
      } catch (error) {
        if (error && /已有批量采集/.test(String(error.message))) throw error;
        // 旧进程已不在，接管锁
      }
    }
  }
  writeFileSync(lock, String(process.pid), "utf8");
  return () => {
    try {
      if (Number(readFileSync(lock, "utf8").trim()) === process.pid) rmSync(lock, { force: true });
    } catch {
      // ignore
    }
  };
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// --- batch run ------------------------------------------------------------------------------

function makeLogSplitter(onLine) {
  let buf = "";
  return {
    push(chunk) {
      buf += chunk.toString("utf8");
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        onLine(line);
      }
    },
    flush() {
      if (buf.trim()) onLine(buf);
      buf = "";
    },
  };
}

function appendGameLog(game, text) {
  try {
    appendFileSync(game.logFile, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  } catch {
    // ignore
  }
}

function farmArgsFor(game, remaining, cfg) {
  const gameConf = readRecorderConfig(game.gid);
  const rows = gameConf.harvestRows ?? cfg.rowsMap[String(game.gid)] ?? cfg.rows ?? null;
  const args = [
    AUTOSPIN, "farm",
    "--session", game.session,
    "--rounds", String(remaining),
    "--out", game.outBase,
    "--url", game.url,
    "--total", String(cfg.total),
    "--max-restarts", String(cfg.maxRestarts),
    "--interval", "2",
    "--delay-ms", "200",
    "--pause-ms", "200",
    "--check-seconds", String(cfg.farmCheckSeconds),
    "--stall-seconds", String(cfg.stallSeconds),
    "--report-seconds", String(cfg.farmReportSeconds),
  ];
  if (rows !== null && rows !== undefined && Number.isFinite(Number(rows))) args.push("--rows", String(rows));
  if (cfg.pft !== null) args.push("--pft", cfg.pft);
  return args;
}

function waitChild(child) {
  return new Promise((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
}

function saveSessionTail(game, runtime) {
  if (!game.sessionOpened) return;
  log(`[${game.gid}] farm 异常退出，尝试补收页面尾巴后保存`);
  try {
    runAutospinSync(["stop", "--session", game.session], 15000);
  } catch {
    // ignore
  }
  try {
    const h = runAutospinSync(["harvest", "--session", game.session, "--retries", "1", "--retry-ms", "0"], 20000);
    if (h && h.status === 0) log(`[${game.gid}] 补收历史完成: ${truncate(h.stdout, 160)}`);
  } catch {
    // ignore
  }
  try {
    const d = runAutospinSync(["dump", game.outBase, "--session", game.session], 60000);
    if (d && d.status === 0) log(`[${game.gid}] 补存完成: ${truncate(d.stdout, 200)}`);
  } catch {
    // ignore
  }
  game.counter.refresh();
}

function finishGame(game, cfg, runtime) {
  const count = game.counter.refresh();
  let marked = false;
  try {
    marked = markCsvDone(cfg.csv, game.gid);
  } catch (error) {
    log(`[${game.gid}] 写回 CSV DONE 失败: ${error.message}`);
    throw error;
  }
  const closed = closeSession(game.session);
  game.status = "done";
  game.progress = count;
  game.childPid = null;
  game.completedAt = Date.now();
  runtime.doneCount += 1;
  log(`[${game.gid}] 采集完成 ${count}/${cfg.total} 条${marked ? "，CSV 已标记 DONE" : "（CSV 已是 DONE）"}，已关闭浏览器会话 ${game.session}${closed ? "" : "（关闭未确认）"}`);
  writeState(runtime);
  log(`[调度] 队列剩余 ${runtime.queue.length}，活跃 ${runtime.running}/${cfg.concurrency}，下一步自动补位`);
}

function loginSkipReason(game, count) {
  const text = String(game.pageAlert || "");
  const m = /错误代码[：:]\s*([A-Za-z0-9]+)/.exec(text);
  return `登录失败${m ? `（错误代码 ${m[1]}）` : ""}，连续 ${count} 次检查仍失败，可能维护`;
}

function skipGame(game, cfg, runtime, reason) {
  const count = game.counter.refresh();
  let marked = false;
  try {
    marked = markCsvSkipped(cfg.csv, game.gid, reason);
  } catch (error) {
    log(`[${game.gid}] 写回 CSV SKIP 失败: ${error.message}`);
  }
  const closed = closeSession(game.session);
  game.sessionOpened = false;
  game.child = null;
  game.childPid = null;
  game.status = "skipped";
  game.skipReason = reason;
  game.progress = count;
  game.skipRequested = null;
  runtime.skippedCount += 1;
  log(`[${game.gid}] 跳过采集：${reason}${marked ? "；CSV 已标记 SKIP 并记录原因" : ""}，已关闭浏览器会话 ${game.session}${closed ? "" : "（关闭未确认）"}`);
  writeState(runtime);
  log(`[调度] 队列剩余 ${runtime.queue.length}，活跃 ${runtime.running}/${cfg.concurrency}，下一个游戏自动补位`);
}

function requestSkip(game, runtime, reason) {
  if (game.skipRequested) return;
  game.skipRequested = reason;
  log(`[${game.gid}] 连续登录失败，终止当前 farm，关闭网页后由下一个游戏补位`);
  if (game.child && !game.child.killed) {
    const child = game.child;
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (child.exitCode === null) child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 5000).unref?.();
  }
}

async function runGame(game, cfg, runtime) {
  let attempt = 0;
  let lastLocal = game.counter.refresh();
  game.progress = lastLocal;
  // 开始采集即写 CSV=doing，异常中断后也能看出来打在哪个游戏上
  if (!game.markedDoing) {
    try {
      markCsvStatus(cfg.csv, game.gid, "doing");
      log(`[${game.gid}] CSV 状态已标记 doing`);
    } catch (error) {
      log(`[${game.gid}] 写回 CSV doing 失败: ${error.message}`);
    }
    game.markedDoing = true;
  }
  // 清理同名残留会话，避免上次崩溃留下的浏览器堆积
  closeSession(game.session);
  while (!runtime.stopping) {
    if (game.skipRequested) {
      closeSession(game.session);
      game.sessionOpened = false;
      skipGame(game, cfg, runtime, game.skipRequested);
      return;
    }
    try {
      const local = game.counter.refresh();
      game.progress = local;
      if (local >= cfg.total) {
        finishGame(game, cfg, runtime);
        return;
      }
      const remaining = cfg.total - local;
      attempt += 1;
      game.attempt = attempt;
      game.status = "active";
      game.noProgressAttempts = game.noProgressAttempts || 0;
      game.parsed = freshParsed(local);
      game.lastLogAt = Date.now();
      game.lastError = null;

      // 每次尝试都重建页面，避免旧页面内存与 dump 基线重叠
      closeSession(game.session);
      game.sessionOpened = false;
      appendGameLog(game, `[batch ${bjStamp()}] [${game.gid}] 开始第 ${attempt} 次 farm 进程 (session ${game.session}, 还需 ${remaining} 局)`);
      // 并发同时登录会被服务端挡下（verifySession 失败）；新开/重开页面按间隔错峰。
      const waitMs = Math.max(0, (runtime.nextLoginAt || 0) - Date.now());
      runtime.nextLoginAt = Math.max(Date.now(), runtime.nextLoginAt || 0) + cfg.loginInterval * 1000;
      if (waitMs > 0) {
        log(`[${game.gid}] 错峰等待 ${Math.ceil(waitMs / 1000)}s 后打开 ${game.session}`);
        await sleep(waitMs);
        if (runtime.stopping) break;
      }
      log(`[${game.gid}] 第 ${attempt} 次尝试：打开 ${game.session}，目标补充 ${remaining} 局`);
      const opened = await runProcess(BUN, [AUTOSPIN, "open", "--session", game.session, game.url], 120000);
      if (!opened.ok) {
        throw new Error(`打开页面失败: ${truncate(opened.err || opened.out)}`);
      }
      game.sessionOpened = true;
      await sleep(500);
      if (runtime.stopping) break;

      const child = spawn(BUN, farmArgsFor(game, remaining, cfg), {
        cwd: process.cwd(),
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      game.child = child;
      game.childPid = child.pid;
      game.recovering = false;
      writeState(runtime);

      const onLine = (line) => {
        if (!line) return;
        game.lastLogAt = Date.now();
        const event = parseLogLine(line);
        if (event && applyParsed(game.parsed, event, Date.now())) {
          if (event.type === "progress" || event.type === "report" || event.type === "check") {
            game.lastProgressAt = game.parsed.lastProgressAt;
          }
        }
        if (event && event.type === "start") game.lastError = null;
        if (event && event.type === "progress" && !event.errorCode && !event.stopReason) game.lastError = null;
        if (event && event.type === "progress" && (event.spins || 0) > 0) {
          game.loginFailCount = 0;
          game.pageAlert = null;
        }
        if (event && event.type === "error") game.lastError = event.message;
        if (/错误[:：]/.test(line) || /失败:/.test(line)) game.lastError = truncate(line, 300);
      };
      const outSplit = makeLogSplitter((line) => {
        appendFileSync(game.logFile, `${line}\n`, "utf8");
        onLine(line);
      });
      const errSplit = makeLogSplitter((line) => {
        appendFileSync(game.logFile, `${line}\n`, "utf8");
        onLine(line);
      });
      child.stdout.on("data", (d) => outSplit.push(d));
      child.stderr.on("data", (d) => errSplit.push(d));
      const exit = await waitChild(child);
      outSplit.flush();
      errSplit.flush();
      game.child = null;
      game.childPid = null;
      game.lastLogAt = Date.now();
      game.recovering = false;
      log(`[${game.gid}] farm 退出 code=${exit.code} signal=${exit.signal || "-"}（第 ${attempt} 次）`);

      if (runtime.stopping) {
        // 退出时的收尾（保存 + 关闭会话）由 onSignal 并行处理，这里不要抢先关页面
        game.sessionOpened = false;
        break;
      }
      if (game.skipRequested) {
        closeSession(game.session);
        game.sessionOpened = false;
        skipGame(game, cfg, runtime, game.skipRequested);
        return;
      }

      const after = game.counter.refresh();
      game.progress = Math.max(after, game.parsed.latestReportUnique || 0);
      if (exit.code !== 0) {
        saveSessionTail(game, runtime);
      }
      const afterTail = game.counter.refresh();
      game.progress = Math.max(afterTail, game.parsed.latestReportUnique || 0);
      if (afterTail >= cfg.total) {
        closeSession(game.session);
        game.sessionOpened = false;
        finishGame(game, cfg, runtime);
        return;
      }

      if (exit.code !== 0) {
        game.failures = (game.failures || 0) + 1;
        const delay = Math.min(cfg.retryDelay * Math.pow(1.3, Math.min(game.failures - 1, 8)), 300);
        log(`[${game.gid}] 采集进程异常退出，${delay.toFixed(0)}s 后重试（失败 ${game.failures} 次）`);
        closeSession(game.session);
        game.sessionOpened = false;
        game.status = "retrying";
        writeState(runtime);
        await sleep(delay * 1000);
      } else if (afterTail <= lastLocal) {
        game.noProgressAttempts += 1;
        const delay = Math.min(cfg.retryDelay * Math.pow(1.5, Math.min(game.noProgressAttempts - 1, 5)), 300);
        log(`[${game.gid}] 本轮未新增唯一数据（${afterTail}/${cfg.total}），${delay.toFixed(0)}s 后重试`);
        closeSession(game.session);
        game.sessionOpened = false;
        game.status = "retrying";
        writeState(runtime);
        await sleep(delay * 1000);
      } else {
        game.noProgressAttempts = 0;
        game.failures = 0;
        // 本轮落盘后仍有缺口（丢行/去重），关闭旧页面并在下一轮补足
        closeSession(game.session);
        game.sessionOpened = false;
      }
      lastLocal = afterTail;
    } catch (error) {
      if (runtime.stopping) break;
      game.failures = (game.failures || 0) + 1;
      game.lastError = String((error && error.message) || error);
      log(`[${game.gid}] 采集异常: ${truncate(game.lastError, 300)}`);
      closeSession(game.session);
      game.sessionOpened = false;
      game.status = "retrying";
      writeState(runtime);
      const delay = Math.min(cfg.retryDelay * Math.pow(1.3, Math.min(game.failures - 1, 8)), 300);
      await sleep(delay * 1000);
    }
  }
}

function recoverStuck(game) {
  if (game.recovering || !game.child) return;
  game.recovering = true;
  const child = game.child;
  log(`[${game.gid}] 子进程 ${game.childPid} 无日志超时，终止并重开恢复`);
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
  setTimeout(() => {
    try {
      if (child.exitCode === null) child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 5000).unref?.();
}

function createPump(runtime) {
  const cfg = runtime.cfg;
  const pump = () => {
    while (!runtime.stopping && runtime.running < cfg.concurrency && runtime.queue.length > 0) {
      const game = runtime.queue.shift();
      runtime.running += 1;
      runtime.active.add(game);
      game.status = "active";
      log(`[调度] 开始采集 ${game.gid} ${game.row.nameZh || game.row.nameEn}（并发 ${runtime.running}/${cfg.concurrency}，队列剩余 ${runtime.queue.length}）`);
      writeState(runtime);
      runGame(game, cfg, runtime)
        .then(() => null, (error) => {
          log(`[${game.gid}] 调度异常: ${truncate((error && error.message) || error, 300)}`);
          if (!runtime.stopping && game.status !== "done") {
            game.status = "queued";
            runtime.queue.push(game);
          }
        })
        .finally(() => {
          runtime.active.delete(game);
          runtime.running -= 1;
          writeState(runtime);
          pump();
        });
    }
  };
  return pump;
}

const LOGIN_FAIL_RE = /登录失败|未能成功启动|未能连接到服务器|Invalid player session|verifySession.*(?:失败|error)/i;

// 只读探测页面文本：只在没有 Spin（准备/重载中）时调用，避免干扰正在挂机的页面。
function probePageText(session) {
  const expr = "(() => { try { const t = (document.body && document.body.innerText) || ''; return JSON.stringify({ text: t.replace(/\\s+/g, ' ').slice(0, 400) }); } catch (e) { return JSON.stringify({ error: String(e && e.message || e) }); } })()";
  try {
    const r = spawnPlaywright([`-s=${session}`, "--raw", "eval", expr], 8000);
    if (r.status !== 0) return null;
    const raw = String(r.stdout || "").trim();
    if (!raw) return null;
    let once = JSON.parse(raw);
    if (typeof once === "string") once = JSON.parse(once);
    return once && typeof once.text === "string" ? once.text : null;
  } catch {
    return null;
  }
}

function batchHealthTick(runtime) {
  const cfg = runtime.cfg;
  const now = Date.now();
  log(`健康检查：活跃 ${runtime.running}/${cfg.concurrency} · 队列 ${runtime.queue.length} · 已完成 ${runtime.doneCount}/${runtime.games.length}`);
  for (const game of runtime.active) {
    const logAge = Math.round((now - (game.lastLogAt || now)) / 1000);
    const progAge = Math.round((now - (game.parsed && game.parsed.lastProgressAt ? game.parsed.lastProgressAt : now)) / 1000);
    const progress = runtime.estimateProgress(game);
    const status = game.parsed ? game.parsed.farmState : "starting";
    const spins = game.parsed ? game.parsed.spins : 0;

    // 还没转出过 Spin（页面还在加载/登录失败/刷新恢复）时，读一次页面文本，
    // 明确把「登录失败」暴露到健康检查和状态文件里。
    const stillStarting = !game.parsed || spins === 0 || status === "starting" || status === "reloading" || status === "stalled";
    if (game.child && game.childPid && stillStarting && !game.skipRequested) {
      const text = probePageText(game.session);
      if (text && LOGIN_FAIL_RE.test(text)) {
        game.pageAlert = `页面登录失败: ${truncate(text, 180)}`;
      } else if (text && (!/登录失败|未能成功启动|未能连接到服务器/.test(text))) {
        game.pageAlert = null;
      }
    } else if (!stillStarting) {
      game.pageAlert = null;
    }

    const parts = [
      `[${game.gid}] ${progress}/${cfg.total}`,
      `spin ${spins}`,
      `状态 ${status}`,
      `无进度 ${progAge}s`,
      `日志 ${logAge}s前`,
      `尝试 ${game.attempt || 0}`,
    ];
    if (game.parsed && game.parsed.stopReason) parts.push(`停止:${truncate(game.parsed.stopReason, 60)}`);
    if (game.parsed && game.parsed.errorCode) parts.push(`错误:${game.parsed.errorCode}`);
    if (game.lastError) parts.push(`最近错误:${truncate(game.lastError, 100)}`);
    if (game.pageAlert) parts.push(`页面:${truncate(game.pageAlert, 90)}`);
    log(`健康 ${parts.join(" · ")}`);
    if (game.pageAlert && !game.skipRequested) {
      game.loginFailCount = (game.loginFailCount || 0) + 1;
      const limitText = cfg.loginFailSkip > 0 ? `${game.loginFailCount}/${cfg.loginFailSkip}` : `${game.loginFailCount}`;
      log(`健康警告 [${game.gid}] ${game.pageAlert}（连续登录失败 ${limitText} 次）`);
      if (cfg.loginFailSkip > 0 && game.loginFailCount >= cfg.loginFailSkip) {
        const reason = loginSkipReason(game, game.loginFailCount);
        log(`[${game.gid}] 登录持续失败，标记跳过并记录 CSV 原因：${reason}`);
        requestSkip(game, runtime, reason);
      }
    } else if (!stillStarting) {
      game.loginFailCount = 0;
    }
    if (game.child && game.childPid && !game.recovering && logAge >= cfg.hangSeconds) {
      log(`健康警告 [${game.gid}] 子进程 ${logAge}s 无日志（阈值 ${cfg.hangSeconds}s）`);
      recoverStuck(game);
    }
    if (game.status === "retrying") {
      log(`健康警告 [${game.gid}] 等待重试中（失败 ${game.failures || 0} 次）: ${truncate(game.lastError || "", 160)}`);
    }
  }
  writeState(runtime);
}

function batchReport(runtime) {
  const cfg = runtime.cfg;
  const games = runtime.games;
  let sum = 0;
  const detailed = [];
  for (const game of games) {
    const progress = runtime.estimateProgress(game);
    if (game.status !== "skipped") sum += Math.min(progress, cfg.total);
    let label = "排队";
    if (game.status === "done") label = "DONE";
    else if (game.status === "skipped") label = `SKIP(${game.skipReason || "已跳过"})`;
    else if (game.status === "active") {
      const st = game.parsed ? game.parsed.farmState : "starting";
      label = `采集中(第${game.attempt || 0}次/${st})`;
    } else if (game.status === "retrying") label = "等待重试";
    detailed.push(`  [${game.gid}] ${game.row.nameZh || game.row.nameEn} ${progress}/${cfg.total} · ${label}`
      + (game.parsed && game.parsed.errorCode ? ` · 错误:${game.parsed.errorCode}` : ""));
  }
  const targetTotal = Math.max(0, games.length - (runtime.skippedCount || 0)) * cfg.total;
  const pct = targetTotal > 0 ? ((sum / targetTotal) * 100).toFixed(1) : "0.0";
  log(`批量进度汇报：游戏完成 ${runtime.doneCount}/${games.length}（跳过 ${runtime.skippedCount || 0}）· 总进度 ${sum}/${targetTotal} 局 (${pct}%)`);
  for (const line of detailed) log(line);
}

async function cmdRun(cfg) {
  const releaseLock = acquireLock(cfg);
  mkdirSync(cfg.logsDir, { recursive: true });
  mkdirSync(cfg.outDir, { recursive: true });

  const urlTemplate = resolveUrlTemplate(cfg);
  const { tasks, skipped } = selectTaskRows(cfg.csv, cfg.startGid, cfg.exclude);
  const prevState = readState(cfg);
  let taskGids;
  if (prevState && Array.isArray(prevState.taskGids)
    && prevState.csv === cfg.csv
    && String(prevState.startGid) === String(cfg.startGid)
    && JSON.stringify([...(prevState.exclude || [])].sort()) === JSON.stringify([...cfg.exclude].sort())) {
    taskGids = prevState.taskGids.filter((gid) => tasks.some((row) => row.gid === gid));
    for (const row of tasks) if (!taskGids.includes(row.gid) && !isDoneStatus(row.status) && !isSkippedStatus(row.status)) taskGids.push(row.gid);
  } else {
    taskGids = tasks.filter((row) => !isDoneStatus(row.status) && !isSkippedStatus(row.status)).map((row) => row.gid);
  }
  const rowByGid = new Map(tasks.map((row) => [row.gid, row]));
  const statusMap = csvStatusMap(cfg.csv);
  const games = taskGids.filter((gid) => rowByGid.has(gid)).map((gid) => {
    const row = rowByGid.get(gid);
    const outBase = path.join(cfg.outDir, `${gid}.json`);
    return {
      gid,
      row,
      session: `${cfg.sessionPrefix}${gid}`,
      outBase,
      url: urlForGid(urlTemplate, gid),
      logFile: path.join(cfg.logsDir, `${gid}.log`),
      counter: new DumpCounter(outBase),
      parsed: null,
      status: "queued",
      child: null,
      childPid: null,
      attempt: 0,
      failures: 0,
      noProgressAttempts: 0,
      lastLogAt: null,
    };
  });

  const runtime = {
    cfg,
    games,
    nextLoginAt: 0,
    queue: [],
    active: new Set(),
    running: 0,
    doneCount: 0,
    skippedCount: 0,
    stopping: false,
    estimateProgress(game) {
      const local = game.counter.refresh();
      if (game.status === "done") return local;
      const p = game.parsed;
      if (p) {
        if (p.latestReportUnique !== null && p.latestReportUnique !== undefined) {
          return Math.max(local, p.latestReportUnique);
        }
        if (game.status === "active") {
          return Math.max(local, Math.min(cfg.total, (p.baseLocal || 0) + (p.latestRounds || 0)));
        }
      }
      return local;
    },
  };

  for (const game of games) {
    const status = statusMap.get(game.gid) || game.row.status;
    if (isDoneStatus(status)) {
      game.status = "done";
      game.counter.refresh();
    } else if (isSkippedStatus(status)) {
      game.status = "skipped";
      game.skipReason = game.row.reason || "CSV 已标记跳过";
      game.counter.refresh();
    } else {
      game.status = "queued";
    }
  }
  runtime.queue = games.filter((g) => g.status === "queued");
  runtime.doneCount = games.filter((g) => g.status === "done").length;
  runtime.skippedCount = games.filter((g) => g.status === "skipped").length;
  log(`批量采集启动：任务 ${games.length} 个游戏，并发 ${cfg.concurrency}，每个目标 ${cfg.total} 局，从 gid=${cfg.startGid} 开始，排除 ${[...cfg.exclude].join(",") || "无"}`);
  log(`队列顺序: ${runtime.queue.map((g) => g.gid).join(", ") || "无"}；已完成跳过 ${runtime.doneCount} 个；已标记 SKIP ${runtime.skippedCount} 个；排除 ${skipped.length} 个`);
  log(`URL 模板: ${urlTemplate}`);

  const cleanupSessions = () => {
    for (const game of runtime.active) {
      if (game.child && !game.child.killed) {
        try {
          game.child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
      closeSession(game.session);
    }
  };
  const onSignal = (signal) => {
    if (runtime.stopping) return;
    runtime.stopping = true;
    const active = [...runtime.active];
    log(`收到 ${signal}，并行保存 ${active.length} 个活跃游戏数据并关闭浏览器`);
    for (const game of active) {
      if (game.child && !game.child.killed) {
        try {
          game.child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    void (async () => {
      await Promise.all(active.map(async (game) => {
        try {
          await runProcess(BUN, [AUTOSPIN, "stop", "--session", game.session], 8000);
          await runProcess(BUN, [AUTOSPIN, "harvest", "--session", game.session, "--retries", "1", "--retry-ms", "0"], 8000);
          const dumped = await runProcess(BUN, [AUTOSPIN, "dump", game.outBase, "--session", game.session], 15000);
          const count = game.counter.refresh();
          log(`[${game.gid}] 退出前已保存 ${count}/${cfg.total} 条${dumped && dumped.ok ? "" : " (dump 未确认)"}`);
        } catch (error) {
          log(`[${game.gid}] 退出前保存失败: ${truncate((error && error.message) || error, 160)}`);
        }
        await closeSessionAsync(game.session);
      }));
      try {
        writeState(runtime);
      } catch {
        // ignore
      }
      releaseLock();
      process.exit(0);
    })();
  };
  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  const pump = createPump(runtime);
  writeState(runtime);
  pump();
  let lastCheck = Date.now();
  let lastReport = 0;
  let lastQueueWarn = 0;

  while (runtime.running > 0 || runtime.queue.length > 0) {
    const now = Date.now();
    if (now - lastCheck >= cfg.checkSeconds * 1000) {
      lastCheck = now;
      batchHealthTick(runtime);
    }
    if (now - lastReport >= cfg.reportSeconds * 1000) {
      lastReport = now;
      batchReport(runtime);
    }
    if (runtime.queue.length === 0 && runtime.running === 0) break;
    if (runtime.running < cfg.concurrency && runtime.queue.length > 0 && now - lastQueueWarn > 10000) {
      lastQueueWarn = now;
      pump();
    }
    await sleep(1000);
  }

  if (!runtime.stopping) {
    batchReport(runtime);
    log(`批量采集结束：DONE ${runtime.doneCount}/${games.length}，跳过 ${runtime.skippedCount} 个`);
    writeState(runtime);
  }
  releaseLock();
}

// --- monitor --------------------------------------------------------------------------------

function monitorEstimate(counter, parsed, cfg, done) {
  const local = counter.refresh();
  if (done) return local;
  if (parsed) {
    if (parsed.latestReportUnique !== null && parsed.latestReportUnique !== undefined) {
      return Math.max(local, parsed.latestReportUnique);
    }
    if (parsed.harvested > 0) return Math.max(local, local + parsed.harvested);
    if (parsed.latestRounds > 0) return Math.max(local, local + parsed.latestRounds);
  }
  return local;
}

function monitorRows(cfg, state) {
  const { tasks, allRows } = selectTaskRows(cfg.csv, cfg.startGid, cfg.exclude);
  const statusMap = csvStatusMap(cfg.csv);
  const allByGid = new Map(tasks.map((row) => [row.gid, row]));
  for (const row of allRows) if (!allByGid.has(row.gid)) allByGid.set(row.gid, row);
  let taskGids;
  if (state && Array.isArray(state.taskGids) && state.taskGids.length) {
    taskGids = state.taskGids.filter((gid) => allByGid.has(gid));
  } else {
    taskGids = tasks.filter((row) => !isDoneStatus(row.status)).map((row) => row.gid);
  }
  return { taskGids, allByGid, statusMap };
}

function monitorReport(cfg) {
  const state = readState(cfg);
  const { taskGids, allByGid, statusMap } = monitorRows(cfg, state);
  const counters = new Map();
  const stateFresh = state && (Date.now() - (state.updatedAt || 0) < Math.max(cfg.checkSeconds * 3, 180) * 1000);
  const statePidAlive = state ? pidAlive(state.pid) : false;
  const now = Date.now();
  let sum = 0;
  let doneCount = 0;
  let skippedCount = 0;
  let pendingCount = 0;
  const lines = [];
  const warnings = [];
  for (const gid of taskGids) {
    const row = allByGid.get(gid);
    const outBase = path.join(cfg.outDir, `${gid}.json`);
    let counter = counters.get(gid);
    if (!counter) {
      counter = new DumpCounter(outBase);
      counters.set(gid, counter);
    }
    const csvSayDone = isDoneStatus(statusMap.get(gid));
    const csvSaySkip = isSkippedStatus(statusMap.get(gid));
    const sg = state && state.games ? state.games[gid] : null;
    const skipReason = (sg && sg.skipReason) || row.reason || "";
    const session = (sg && sg.session) || `${cfg.sessionPrefix}${gid}`;
    const logFile = (sg && sg.logFile) || path.join(cfg.logsDir, `${gid}.log`);
    const logParsed = parseLatestAttemptLog(logFile);
    const logAge = logParsed ? Math.round((now - logParsed.mtimeMs) / 1000) : null;
    let progress = monitorEstimate(counter, logParsed, cfg, csvSayDone);
    const active = sg && sg.status === "active" && statePidAlive;
    if (active && logParsed) {
      // 活跃游戏优先使用当前日志里的去重进度
      const combined = monitorEstimate(counter, logParsed, cfg, false);
      progress = Math.max(counter.refresh(), combined);
    }
    const done = csvSayDone || (!csvSaySkip && progress >= cfg.total);
    if (done) doneCount += 1;
    else if (csvSaySkip) skippedCount += 1;
    else pendingCount += 1;
    if (!csvSaySkip) sum += Math.min(progress, cfg.total);

    let statusText;
    if (csvSaySkip) statusText = `SKIP${skipReason ? `(${skipReason})` : ""}`;
    else if (done && csvSayDone) statusText = "DONE";
    else if (csvSayDone) statusText = "DONE(CSV)";
    else if (active) {
      const st = (logParsed && logParsed.farmState) || (sg && sg.farmState) || "?";
      statusText = `采集中(${st})`;
    } else if (sg && sg.status === "retrying") statusText = "等待重试";
    else statusText = "排队/未启动";

    const errParts = [];
    const errCode = (logParsed && logParsed.errorCode) || (sg && sg.errorCode);
    if (errCode) errParts.push(`错误:${errCode}`);
    const lastError = (logParsed && logParsed.lastError) || (sg && sg.lastError);
    if (lastError && !done && !csvSaySkip && !(logParsed && logParsed.farmState === "running")) errParts.push(`最近:${truncate(lastError, 80)}`);
    const pageAlert = sg && sg.pageAlert;
    if (pageAlert && !done && !csvSaySkip) errParts.push(truncate(pageAlert, 100));
    lines.push(`  [${gid}] ${row.nameZh || row.nameEn} ${progress}/${cfg.total} · ${statusText}`
      + (logParsed && logParsed.spins ? ` · spin ${logParsed.spins}` : "")
      + (logAge !== null && !done && !csvSaySkip ? ` · 日志 ${logAge}s前` : "")
      + (errParts.length ? ` · ${errParts.join(" · ")}` : ""));

    if (!done && !csvSaySkip && active) {
      if (!sg.childPid || !pidAlive(sg.childPid)) {
        warnings.push(`[${gid}] 状态为 active 但 farm 子进程不在`);
      }
      if (logAge !== null && logAge > cfg.hangSeconds) {
        warnings.push(`[${gid}] 日志已 ${logAge}s 未更新（阈值 ${cfg.hangSeconds}s）`);
      }
      if (logParsed && logParsed.stopReason) {
        warnings.push(`[${gid}] farm 已停止: ${truncate(logParsed.stopReason, 100)}`);
      }
      if (pageAlert) {
        warnings.push(`[${gid}] ${truncate(pageAlert, 160)}`);
      }
    }
  }
  const targetTotal = Math.max(0, taskGids.length - skippedCount) * cfg.total;
  const pct = targetTotal > 0 ? ((sum / targetTotal) * 100).toFixed(1) : "0.0";
  log(`批量进度汇报：DONE ${doneCount}/${taskGids.length}（跳过 ${skippedCount}）· 总进度 ${sum}/${targetTotal} 局 (${pct}%)`);
  for (const line of lines) log(line);
  if (state) {
    const age = state.updatedAt ? Math.round((now - state.updatedAt) / 1000) : "?";
    log(`批量健康：调度进程 pid=${state.pid} ${statePidAlive ? "存活" : "已退出"} · 状态更新 ${age}s前`
      + (stateFresh ? "" : " · 状态可能已过期"));
    if (!statePidAlive && pendingCount > 0) warnings.push(`调度进程 pid=${state.pid} 已退出，但仍有 ${pendingCount} 个未 DONE 游戏`);
  } else {
    log("批量健康：未找到 state.json（批量采集可能尚未启动）");
  }
  for (const warning of warnings) log(`健康警告：${warning}`);
  return { doneCount, skippedCount, total: taskGids.length, progress: sum, targetTotal };
}

async function cmdMonitor(cfg) {
  for (;;) {
    monitorReport(cfg);
    if (cfg.once) return;
    await sleep(cfg.interval * 1000);
  }
}

// --- entry ---------------------------------------------------------------------------------

const cfg = parseArgs(process.argv.slice(2));
try {
  if (cfg.command === "monitor") await cmdMonitor(cfg);
  else await cmdRun(cfg);
} catch (error) {
  console.error(`[batch ${bjStamp()}] 失败: ${error && error.message ? error.message : error}`);
  process.exit(1);
}
