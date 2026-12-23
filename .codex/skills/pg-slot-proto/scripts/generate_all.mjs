#!/usr/bin/env node
// Bulk-deobfuscate every numeric game under static/client/slots and export one
// proto per game into slots/proto.
//
//   node generate_all.mjs [--elec static/client/slots] [--out slots/proto]
//                         [--work /tmp/pg-slot-proto-wc] [--jobs 4] [--force]
//
// Games whose bundle has no Protoutils decorators (legacy v2 JSON clients)
// are reported as skipped. All protobuf games use static bundle extraction.
// Syntax is validated with protobufjs parse + resolveAll; this is not the
// byte-level wire check, which still needs real captured traffic.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const repoRequire = createRequire(path.join(repoRoot, "package.json"));
const protobuf = repoRequire("protobufjs");

function parseArgs(argv) {
  const opts = {
    elec: path.join(repoRoot, "static/client/slots"),
    out: path.join(repoRoot, "slots/proto"),
    docs: path.join(repoRoot, "slots/docs/玩法"),
    work: path.join(os.tmpdir(), "pg-slot-proto-wc"),
    jobs: 4,
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--force") opts.force = true;
    else if (arg === "--elec" || arg === "--src") opts.elec = path.resolve(argv[++i]);
    else if (arg === "--out") opts.out = path.resolve(argv[++i]);
    else if (arg === "--docs") opts.docs = path.resolve(argv[++i]);
    else if (arg === "--work") opts.work = path.resolve(argv[++i]);
    else if (arg === "--jobs") opts.jobs = Math.max(1, Number(argv[++i]) || 4);
    else if (arg === "-h" || arg === "--help") {
      console.error("Usage: node generate_all.mjs [--elec|--src dir] [--out dir] [--docs dir] [--work dir] [--jobs n] [--force]");
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.length > 100000) out = out.slice(-100000);
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
      if (err.length > 100000) err = err.slice(-100000);
    });
    child.on("error", (error) => resolve({ ok: false, out, err: String(error) }));
    child.on("close", (code) => resolve({ ok: code === 0, out, err, code }));
  });
}

function findGameBundle(dir) {
  const mainDir = path.join(dir, "assets/main");
  if (!fs.existsSync(mainDir)) return null;
  const file = fs.readdirSync(mainDir)
    .filter((name) => /^index\.[A-Za-z0-9]+\.js$/.test(name))
    .sort()[0];
  return file ? path.join(mainDir, file) : null;
}

function countMessages(ns) {
  let count = 0;
  for (const obj of Object.values(ns || {})) {
    if (!obj || typeof obj !== "object") continue;
    if (obj.fields) count += 1;
    if (obj.nested) count += countMessages(obj.nested);
  }
  return count;
}

function validateSyntax(file) {
  const root = new protobuf.Root();
  protobuf.parse(fs.readFileSync(file, "utf8"), root);
  root.resolveAll();
  return countMessages(root.nested);
}

// Keep the published 135 package so existing protocol consumers can load it.
const packages = new Map([["135", "pg.wild_bounty_sd"]]);

const opts = parseArgs(process.argv.slice(2));
fs.mkdirSync(opts.out, { recursive: true });
fs.mkdirSync(opts.work, { recursive: true });

const deobfuscate = path.join(here, "deobfuscate.sh");
const generate = path.join(here, "generate_proto.mjs");
const generateDoc = path.join(here, "generate_protocol_md.mjs");

const games = fs.readdirSync(opts.elec, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
  .map((entry) => entry.name)
  .map((id) => ({ id, dir: path.join(opts.elec, id) }))
  .filter((game) => findGameBundle(game.dir))
  .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));

async function processGame(game) {
  const { id } = game;
  const outFile = path.join(opts.out, `${id}.proto`);
  const bundle = findGameBundle(game.dir);
  const workDir = path.join(opts.work, id);
  const deobf = path.join(workDir, "deobfuscated.js");

  if (opts.force || !fs.existsSync(deobf)) {
    const res = await run(deobfuscate, [bundle, workDir]);
    if (!res.ok) {
      // deobfuscate.sh exits 2 for valid legacy bundles that have no decorators.
      if (!fs.existsSync(deobf)) {
        return { id, status: "failed", detail: res.err.trim().split("\n").slice(-2).join(" | ") };
      }
    }
  }

  const source = fs.readFileSync(deobf, "utf8");
  if (!source.includes("givenName:") || !source.includes(".api(")) {
    return {
      id,
      status: "skipped",
      detail: "no Protoutils @api/givenName decorators (legacy v2 JSON client)",
    };
  }

  const args = [generate, workDir, "-o", outFile];
  if (packages.has(id)) args.push("--package", packages.get(id));
  const res = await run(process.execPath, args);
  if (!res.ok) {
    return { id, status: "failed", detail: res.err.trim().split("\n").slice(-2).join(" | ") };
  }
  let messages;
  try {
    messages = validateSyntax(outFile);
  } catch (error) {
    return { id, status: "failed", detail: `proto parse/resolve failed: ${error.message}` };
  }
  return { id, status: "ok", detail: `messages=${messages}` };
}

const results = [];
let next = 0;
async function worker() {
  while (next < games.length) {
    const game = games[next++];
    const result = await processGame(game);
    results.push(result);
    console.error(`${result.id}: ${result.status}${result.detail ? ` (${result.detail})` : ""}`);
  }
}

await Promise.all(Array.from({ length: Math.min(opts.jobs, games.length) }, () => worker()));
for (const result of results) {
  if (result.status === "failed") continue;
  const args = [generateDoc, result.id, "--proto", path.join(opts.out, `${result.id}.proto`), "--docs", opts.docs];
  if (result.status === "skipped") args.push("--legacy");
  const doc = await run(process.execPath, args);
  if (!doc.ok) {
    result.status = "failed";
    console.error(`${result.id}: documentation failed (${doc.err.trim()})`);
  }
}

// Append the protocol link to the manual index table when present.
const readmeFile = path.join(opts.docs, "README.md");
if (fs.existsSync(readmeFile)) {
  const lines = fs.readFileSync(readmeFile, "utf8").split("\n");
  const patched = lines.map((line) => {
    const row = /^\| (\d+) \|(.*)\|([^|]*)\|$/.exec(line);
    if (!row) return line;
    const gid = row[1];
    if (!fs.existsSync(path.join(opts.docs, gid, "protocol.md"))) return line;
    if (line.includes(`(${gid}/protocol.md)`)) return line;
    return `${line.slice(0, -1).replace(/\s+$/, "")} · [协议](${gid}/protocol.md) |`;
  });
  if (patched.join("\n") !== lines.join("\n")) {
    fs.writeFileSync(readmeFile, patched.join("\n"), "utf8");
  }
}

results.sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
const ok = results.filter((r) => r.status === "ok").length;
const skipped = results.filter((r) => r.status === "skipped").length;
const failed = results.filter((r) => r.status === "failed").length;
console.error(`done: ${ok} ok, ${skipped} skipped, ${failed} failed -> ${opts.out}`);
if (failed) process.exitCode = 1;
