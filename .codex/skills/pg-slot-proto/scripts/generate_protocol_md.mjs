#!/usr/bin/env node
// Write slots/docs/玩法/<gid>/protocol.md from slots/proto/<gid>.proto.
//
//   node generate_protocol_md.mjs <gid> [--proto slots/proto/<gid>.proto]
//                                 [--docs slots/docs/玩法]
//
// Called by generate_all.mjs after each proto is generated. Game names come
// from slots/testData/elec_game_names.csv when available.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { GAME_INFO_REQUEST, REQUEST_ENVELOPE, RESPONSE_ENVELOPE, SYSTEM_ENVELOPE, historyOnly, transactionType } from "./envelope.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const require = createRequire(path.join(repoRoot, "package.json"));
const protobuf = require("protobufjs");

function parseArgs(argv) {
  const opts = {
    gid: null,
    proto: null,
    legacy: false,
    docs: path.join(repoRoot, "slots/docs/玩法"),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--proto") opts.proto = path.resolve(argv[++i]);
    else if (arg === "--docs") opts.docs = path.resolve(argv[++i]);
    else if (arg === "--legacy") opts.legacy = true;
    else if (!opts.gid && !arg.startsWith("-")) opts.gid = arg;
    else if (arg === "-h" || arg === "--help") {
      console.error("Usage: node generate_protocol_md.mjs <gid> [--proto file] [--docs dir]");
      process.exit(0);
    }
  }
  if (!opts.gid) {
    console.error("Usage: node generate_protocol_md.mjs <gid> [--proto file] [--docs dir]");
    process.exit(2);
  }
  if (!opts.proto) opts.proto = path.join(repoRoot, "slots/proto", `${opts.gid}.proto`);
  return opts;
}

const csvFile = path.join(repoRoot, "slots/testData/elec_game_names.csv");
const gameNames = new Map();
if (fs.existsSync(csvFile)) {
  for (const line of fs.readFileSync(csvFile, "utf8").split(/\r?\n/).slice(1)) {
    const parts = line.split(",");
    if (parts.length >= 3) gameNames.set(parts[0].trim(), { en: parts[1].trim(), zh: parts[2].trim() });
  }
}

function fieldTypeText(field) {
  if (field.map) return `map<${field.keyType}, ${field.type}>`;
  // protobufjs marks every proto3 scalar field optional, so only show repeated.
  return `${field.repeated ? "repeated " : ""}${field.type}`;
}

function parseFieldComments(protoText) {
  // message -> field -> trailing comment
  const comments = new Map();
  let msg = null;
  for (const line of protoText.split("\n")) {
    const m = /^message\s+(\w+)\s*\{/.exec(line);
    if (m) { msg = m[1]; continue; }
    if (/^}/.test(line)) { msg = null; continue; }
    if (!msg) continue;
    const f = /^\s+(?:map<[^>]+>|repeated\s+\S+|optional\s+\S+|\S+)\s+(\w+)\s*=\s*\d+;\s*(?:\/\/\s*(.*))?$/.exec(line);
    if (!f) continue;
    if (!comments.has(msg)) comments.set(msg, new Map());
    if (f[2]) comments.get(msg).set(f[1], f[2].trim());
  }
  return comments;
}

function renderMessage(msg, label, comments, envelope = []) {
  const lines = [`### ${label} \`${msg.name}\``, "", "| 字段号 | 名称 | 类型 | 说明 |", "| --- | --- | --- | --- |"];
  const fields = Object.values(msg.type.fields).sort((a, b) => a.id - b.id);
  for (const f of fields) {
    const env = envelope.some((e) => e.id === f.id && e.name === f.name);
    const role = msg.type.fields.ci === f && f.id === 900 ? "仅 GameInfo/Get" : env ? "信封" : "业务";
    const note = comments.get(msg.shortName)?.get(f.name);
    const typeText = fieldTypeText(f);
    lines.push(`| ${f.id} | \`${f.name}\` | \`${typeText}\` | ${role}${note ? ` · ${note}` : ""} |`);
  }
  lines.push("");
  return lines;
}

const opts = parseArgs(process.argv.slice(2));
const { gid } = opts;
const names = gameNames.get(gid);
const title = names ? `${gid} ${names.zh}（${names.en}）` : gid;
const outDir = path.join(opts.docs, gid);
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "protocol.md");

if (opts.legacy) {
  const text = [
    `# ${title} 协议`,
    "",
    "该游戏是 legacy `/v2/Spin` JSON 客户端：静态 bundle 不含 `Protoutils` / `@api` 装饰器，没有 protobuf 协议可导出。",
    "",
    "请求为 `application/x-www-form-urlencoded`，响应为 `application/json`。",
    "",
  ].join("\n");
  // A hand-curated v2 JSON protocol has section headings; keep it on re-export.
  const existing = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
  if (/^## /m.test(existing)) {
    console.error(`protocol.md: ${gid} (legacy, kept existing)`);
    process.exit(0);
  }
  fs.writeFileSync(outFile, text, "utf8");
  console.error(`protocol.md: ${gid} (legacy)`);
  process.exit(0);
}

const protoText = fs.readFileSync(opts.proto, "utf8");
const root = protobuf.parse(protoText, { keepCase: true }).root;
root.resolveAll();
const messages = [];
(function walk(ns, prefix) {
  for (const [key, value] of Object.entries(ns || {})) {
    if (!value || typeof value !== "object") continue;
    if (value.fields) messages.push({ name: prefix + key, shortName: key, type: value });
    if (value.nested) walk(value.nested, `${prefix}${key}.`);
  }
})(root.nested, "");
const comments = parseFieldComments(protoText);

const response = transactionType(messages);
const requests = messages.filter(({ shortName }) => shortName.endsWith("BetRequest"));
const infoRequest = messages.find(({ shortName }) => shortName === "SlotGameInfoRequest");
const infoPayload = messages.find(({ type }) => type === response.type.fields.ci?.resolvedType);
if (!requests.length || !infoRequest || !infoPayload) throw Error(`${gid}: missing request or GameInfo payload`);
const others = messages.filter((m) => m !== response && m !== infoRequest && m !== infoPayload && !requests.includes(m));

const out = [
  `# ${title} 协议`,
  "",
  `数据来源：\`slots/proto/${gid}.proto\`（由 \`static/client/slots/${gid}\` 静态资源导出）。`,
  "传输：`application/octet-stream`，v4 protobuf；传输层字节变换见 `slots/src/core/pgEncryption.ts`。",
  "",
];

out.push("## `v4/Spin`", "");
for (const msg of requests) out.push(...renderMessage(msg, "请求", comments, REQUEST_ENVELOPE));
out.push(...renderMessage(response, "响应", comments, RESPONSE_ENVELOPE));
out.push("## `v4/GameInfo/Get`", "", "返回相同的事务响应结构，额外携带 `ci=900`。", "");
out.push(...renderMessage(infoRequest, "请求", comments, GAME_INFO_REQUEST));
out.push(...renderMessage(infoPayload, "`ci` 载荷", comments, SYSTEM_ENVELOPE));
if (others.length) {
  out.push("## 其它消息", "");
  for (const msg of others) out.push(...renderMessage(msg, "子消息", comments));
}

// testData cross-check summary
const tdDir = path.join(repoRoot, "slots/testData");
const tdFiles = fs.existsSync(tdDir)
  ? fs.readdirSync(tdDir).filter((f) => f.startsWith(`${gid}-`) && f.endsWith(".json"))
  : [];
if (tdFiles.length) {
  const gdKeys = new Set();
  const rsType = response.type.fields.rs?.resolvedType;
  const unknownRespin = new Map();
  for (const file of tdFiles) {
    const json = JSON.parse(fs.readFileSync(path.join(tdDir, file), "utf8"));
    for (const group of json.groups || []) {
      for (const bet of group.bd || []) {
        if (!bet.gd || typeof bet.gd !== "object" || Array.isArray(bet.gd)) continue;
        for (const key of Object.keys(bet.gd)) gdKeys.add(key);
        if (rsType && bet.gd.rs) {
          for (const name in bet.gd.rs) {
            if (Object.hasOwn(rsType.fields, name)) continue;
            const value = bet.gd.rs[name];
            const counts = unknownRespin.get(name) ?? { total: 0, nonempty: 0 };
            counts.total++;
            if (value != null && (typeof value !== "object" || Object.keys(value).length)) counts.nonempty++;
            unknownRespin.set(name, counts);
          }
        }
      }
    }
  }
  const undeclared = [...gdKeys].filter((k) => !Object.hasOwn(response.type.fields, k)).sort();
  const ignored = undeclared.filter((k) => historyOnly(gid, k));
  const missing = undeclared.filter((k) => !historyOnly(gid, k));
  out.push("## testData 核对", "");
  out.push(`- testData 文件：${tdFiles.length}，gd 字段：${gdKeys.size}`);
  if (missing.length) out.push(`- 未声明字段：${missing.join(", ")}`);
  else out.push(unknownRespin.size ? "- 除下列历史附加字段外，gd 顶层字段均见于事务响应。" : "- 除下列历史附加字段外，gd 字段均见于事务响应。");
  if (ignored.length) out.push(`- BetHistory 附加字段（此游戏的 Spin schema 未声明）：${ignored.join(", ")}`);
  for (const [name, { total, nonempty }] of unknownRespin) {
    out.push(`- \`rs.${name}\`：历史出现 ${total} 次，其中非空 ${nonempty} 次。${rsType.name} 未声明该字段，wire 编号待确认。`);
  }
  out.push("- BetHistory JSON 只用于核对字段与值形状，不证明 wire 字段号或字节布局。");
  out.push("");
}

fs.writeFileSync(outFile, `${out.join("\n").trimEnd()}\n`, "utf8");
console.error(`protocol.md: ${outFile}`);
