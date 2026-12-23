#!/usr/bin/env node
// Cross-check slots/testData BetHistory snapshots against the actual Spin response.
// Historical JSON may unwrap protobuf lists/nullable scalars or parse rwsp JSON.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import protobuf from "protobufjs";
import { GAME_INFO_REQUEST, RESPONSE_ENVELOPE, SYSTEM_ENVELOPE, historyOnly, transactionType } from "./envelope.mjs";

const rootDir = fileURLToPath(new URL("../../../../", import.meta.url));
const opts = { proto: path.join(rootDir, "slots/proto"), testdata: path.join(rootDir, "slots/testData") };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "-h" || arg === "--help") {
    console.log("Usage: node verify_testdata.mjs [--proto dir] [--testdata dir]");
    process.exit(0);
  }
  const key = arg.slice(2);
  if (!arg.startsWith("--") || !Object.hasOwn(opts, key) || !args[i + 1] || args[i + 1].startsWith("--")) {
    throw Error(`Unknown or incomplete argument: ${arg}`);
  }
  opts[key] = path.resolve(args[++i]);
}

const numericTypes = new Set([
  "int32", "uint32", "sint32", "fixed32", "sfixed32", "int64", "uint64", "sint64", "fixed64", "sfixed64",
]);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const shape = (value) => Array.isArray(value) ? "array" : value === null ? "null" : typeof value;

// TestData carries these fields even though this game's response schema omits
// them at that path. Keep checking the observed shape without guessing wire ids.
const historicalNested = new Map([
  ["127", new Map([["gd.rs.rnebk", (v) => v === null]])],
]);

function mismatch(field, value, key, historical, element = false) {
  if (value === null) return;
  if (!element && field.map) {
    if (!isObject(value)) return `${key}: expected map, got ${shape(value)}`;
    for (const name in value) {
      if (field.keyType !== "string" && !/^-?\d+$/.test(name)) return `${key}: invalid ${field.keyType} key`;
      const error = mismatch(field, value[name], `${key}{value}`, historical, true);
      if (error) return error;
    }
    return;
  }
  if (!element && field.repeated) {
    if (!Array.isArray(value)) return `${key}: expected array, got ${shape(value)}`;
    for (const item of value) {
      const error = mismatch(field, item, `${key}[]`, historical, true);
      if (error) return error;
    }
    return;
  }
  const fields = field.resolvedType?.fields;
  if (fields) {
    const inner = fields.__value;
    if (inner && !isObject(value)) return mismatch(inner, value, key, historical);
    if (!isObject(value)) return `${key}: expected ${field.type}, got ${shape(value)}`;
    for (const name in value) {
      const childKey = `${key}.${name}`;
      if (!Object.hasOwn(fields, name)) {
        const checkHistorical = historical?.checks.get(childKey);
        if (!checkHistorical) return `${childKey}: not declared in ${field.type}`;
        if (!checkHistorical(value[name])) return `${childKey}: unexpected BetHistory shape (${shape(value[name])})`;
        historical.observed.add(childKey);
        continue;
      }
      const error = mismatch(fields[name], value[name], childKey, historical);
      if (error) return error;
    }
    return;
  }
  const valid = field.type === "bool" ? typeof value === "boolean" :
    field.type === "string" ? typeof value === "string" || (field.name === "rwsp" && isObject(value)) :
    field.type === "bytes" ? typeof value === "string" :
    numericTypes.has(field.type) ? Number.isInteger(value) && (!/^(u|fixed)/.test(field.type) || value >= 0) :
    Number.isFinite(value);
  if (!valid) return `${key}: expected ${field.type}, got ${shape(value)}`;
}

function verifyFields(type, expected) {
  for (const { name, id, type: expectedType, repeated, keyType } of expected) {
    const field = type.fields[name];
    const types = Array.isArray(expectedType) ? expectedType : [expectedType];
    if (field?.id !== id || !types.includes(field.type) || !!field.repeated !== !!repeated || field.keyType !== keyType) {
      throw Error(`${type.name}.${name}: expected ${keyType ? `map<${keyType}, ${types.join("|")}>` : `${repeated ? "repeated " : ""}${types.join("|")}`} ${name}=${id}`);
    }
  }
}

const betFields = [
  { name: "atk", id: 1, type: "string" }, { name: "btt", id: 2, type: "int32" },
  { name: "pf", id: 3, type: ["uint32", "int32"] }, { name: "id", id: 5, type: "string" },
  { name: "wk", id: 12, type: "string" }, { name: "cs", id: 21, type: "double" }, { name: "ml", id: 22, type: "int32" },
];
const testDataByGid = new Map();
for (const file of fs.readdirSync(opts.testdata)) {
  const match = /^(\d+)-.+\.json$/.exec(file);
  if (!match) continue;
  const [, gid] = match;
  if (!testDataByGid.has(gid)) testDataByGid.set(gid, []);
  testDataByGid.get(gid).push(file);
}
const gids = fs.readdirSync(opts.proto).flatMap((file) => /^(\d+)\.proto$/.exec(file)?.slice(1) ?? []);
const protos = new Set(gids);
for (const [gid, files] of testDataByGid) {
  if (!protos.has(gid)) console.log(`${gid}: skipped (${files.length} testData files, no proto)`);
}

let failures = 0;
let checked = 0;
let totalFiles = 0;
let totalSpins = 0;
for (const gid of gids.sort((a, b) => Number(a) - Number(b))) {
  const files = testDataByGid.get(gid) ?? [];
  const problems = new Set();
  const ignored = new Set();
  const historical = historicalNested.has(gid) ? { checks: historicalNested.get(gid), observed: ignored } : undefined;
  const keys = new Set();
  let spins = 0;
  try {
    const text = fs.readFileSync(path.join(opts.proto, `${gid}.proto`), "utf8");
    const { root } = protobuf.parse(text, { keepCase: true });
    root.resolveAll();
    const messages = [];
    function visit(node) {
      if (node instanceof protobuf.Type) messages.push({ name: node.fullName.slice(1), type: node });
      for (const child of node.nestedArray ?? []) visit(child);
    }
    visit(root);
    const { type: response } = transactionType(messages);
    verifyFields(response, RESPONSE_ENVELOPE);
    const ci = response.fields.ci;
    if (ci?.id !== 900 || !ci.resolvedType?.fields || ci.repeated || ci.map) throw Error("missing GameInfo response ci=900");
    verifyFields(ci.resolvedType, SYSTEM_ENVELOPE);
    const infoRequest = messages.find(({ type }) => type.name === "SlotGameInfoRequest");
    if (!infoRequest) throw Error("missing SlotGameInfoRequest");
    verifyFields(infoRequest.type, GAME_INFO_REQUEST);
    const bets = messages.filter(({ type }) => type.name.endsWith("BetRequest"));
    if (!bets.length) throw Error("missing *BetRequest");
    for (const { type } of bets) verifyFields(type, betFields);

    for (const file of files) {
      const { groups } = JSON.parse(fs.readFileSync(path.join(opts.testdata, file), "utf8"));
      if (!Array.isArray(groups)) throw Error(`${file}: missing BetHistory groups`);
      let fileSpins = 0;
      for (const group of groups) {
        for (const { gd } of group.bd ?? []) {
          if (!isObject(gd)) continue;
          fileSpins++;
          for (const key in gd) {
            keys.add(key);
            if (!Object.hasOwn(response.fields, key)) {
              if (historyOnly(gid, key)) ignored.add(key);
              else problems.add(`gd.${key}: not declared in ${response.name}`);
              continue;
            }
            const error = mismatch(response.fields[key], gd[key], `gd.${key}`, historical);
            if (error) problems.add(error);
          }
        }
      }
      if (!fileSpins) problems.add(`${file}: no BetHistory gd records`);
      totalFiles++;
      spins += fileSpins;
    }
  } catch (error) {
    problems.add(error.message);
  }

  if (spins) checked++;
  totalSpins += spins;
  if (problems.size) {
    failures++;
    console.log(`${gid}: FAIL (${problems.size})`);
    for (const problem of problems) console.log(`  - ${problem}`);
  } else {
    console.log(`${gid}: ${files.length ? "ok" : "schema only (no testData)"} (files=${files.length}, gd=${spins}, fields=${keys.size}${ignored.size ? `, history-only=${[...ignored].sort().join(",")}` : ""})`);
  }
}

console.log(`\nchecked ${checked} game(s), ${totalFiles} files, ${totalSpins} gd records, failures: ${failures}`);
if (failures || !checked) process.exitCode = 1;
