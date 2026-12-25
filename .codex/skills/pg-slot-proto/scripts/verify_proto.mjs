#!/usr/bin/env node
// Verify captured PG slot protobufs, including nested messages and map entries.
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import protobuf from "protobufjs";
import { decodeSlotWire } from "../../../../slots/src/core/pgEncryption.ts";

const options = new Map();
const args = process.argv.slice(2);
const usage = "Usage: node verify_proto.mjs --proto file.proto [--request file.json --request-type T] [--response-hex hex | --response-dec-json file.json | --response-wire file.bin --pos-raw N] --response-type T [--allow-map-reordering] [--history bets.json --field rs.espt]";
if (args.includes("--help")) {
  console.log(usage);
  process.exit(0);
}
const normalizeMaps = args.includes("--allow-map-reordering");
const valueFlags = new Set([
  "--proto", "--request", "--request-type", "--response-hex", "--response-dec-json",
  "--response-wire", "--response-type", "--pos-raw", "--history", "--field",
]);
for (let i = 0; i < args.length; i++) {
  const flag = args[i];
  if (flag === "--allow-map-reordering") continue;
  if (!valueFlags.has(flag) || !args[i + 1] || args[i + 1].startsWith("--")) throw Error(`Invalid option ${flag}\n${usage}`);
  if (!options.has(flag)) options.set(flag, []);
  options.get(flag).push(args[++i]);
}
const value = (flag) => options.get(flag)?.[0];
const protoFile = value("--proto");
const responseInputs = ["--response-hex", "--response-dec-json", "--response-wire"];
if (!protoFile || (!value("--request") && !responseInputs.some(value))) throw Error(usage);
const root = new protobuf.Root().loadSync(protoFile, { keepCase: true }).resolveAll();
if (options.has("--history") !== options.has("--field") || (options.has("--field") && !responseInputs.some(value))) {
  throw Error("--history and --field require each other and a response input");
}

// Compare actual response values, not a re-encoding of historical JSON. A
// round-trip alone cannot detect two swapped field names with identical types.
function historyChecks(type) {
  const checks = [...new Set(options.get("--field"))].map((name) => {
    const parts = name.split(".");
    let owner = type;
    for (const [i, part] of parts.entries()) {
      const field = owner?.fields?.[part];
      if (!field?.id || (i < parts.length - 1 && (field.map || field.repeated))) {
        throw Error(`${name}: not a declared response path`);
      }
      owner = field.resolvedType;
    }
    return { name, get: (obj) => parts.reduce((v, k) => v?.[k], obj), matched: new Set() };
  });
  const rows = new Map();
  for (const file of options.get("--history")) {
    const { groups } = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const group of groups) {
      for (const { gd, tid } of group.bd ?? []) {
        if (!gd || !(gd.sid ?? tid)) continue;
        const sid = String(gd.sid ?? tid);
        const values = checks.map(({ get }) => get(gd));
        if (rows.has(sid) && !isDeepStrictEqual(rows.get(sid), values)) throw Error(`${file}: conflicting history for same sid`);
        rows.set(sid, values);
      }
    }
  }
  const empty = (v) => v == null || v === 0 || v === false || v === "" ||
    (typeof v === "object" && !Object.keys(v).length);
  return {
    compare(decoded) {
      const row = rows.get(decoded.sid);
      if (!row) throw Error("response sid not found in BetHistory");
      const actual = type.toObject(decoded, { longs: String });
      for (const [i, { name, get, matched }] of checks.entries()) {
        const wire = get(actual);
        const historical = row[i];
        // A missing zero/default scalar, empty map, or null cannot prove a tag.
        if (empty(wire) && empty(historical)) continue;
        if (!isDeepStrictEqual(wire, historical)) throw Error(`${name}: value differs from BetHistory for the same sid`);
        matched.add(decoded.sid);
      }
    },
    report() {
      for (const { name, matched } of checks) {
        console.log(`${name}: ${matched.size} distinct sid(s) with matching wire values`);
        if (!matched.size) failures++;
      }
    },
  };
}

function hexBytes(hex) {
  const text = hex.replace(/\s/g, "");
  if (!/^(?:[\da-f]{2})+$/i.test(text)) throw Error("Invalid plaintext hex");
  return Buffer.from(text, "hex");
}

function audit(bytes, label, issues, type, entry, signature) {
  const reader = protobuf.Reader.create(bytes);
  const order = signature ? [] : null;
  const maps = signature ? new Map() : null;
  while (reader.pos < reader.len) {
    const start = reader.pos;
    const tag = reader.uint32();
    const id = tag >>> 3;
    const wire = tag & 7;
    if (!id || ![0, 1, 2, 5].includes(wire)) throw Error(`${label}: invalid tag ${id}/${wire} at byte ${start}`);
    const payload = wire === 2 ? reader.bytes() : (reader.skipType(wire), null);
    const field = entry ? (id === 1 || id === 2 ? entry : undefined) : type.fieldsById[id];
    const map = !entry && field?.map;
    const name = !field ? `#${id}` : entry ? (id === 1 ? "key" : "value") : field.name;
    const fieldPath = `${label}.${name}`;
    const resolved = entry && id === 1 ? undefined : field?.resolvedType;
    const child = resolved instanceof protobuf.Type ? resolved : null;
    const scalar = entry && id === 1 ? entry.keyType : field?.type;
    const expected = map || child ? 2 : resolved instanceof protobuf.Enum ? 0 : protobuf.types.basic[scalar];
    const packed = !entry && field?.repeated && expected !== 2;
    let nested;
    if (!field) issues.add(`${fieldPath}: undeclared wire field ${id}/${wire}`);
    else if (wire !== expected && !(packed && wire === 2)) issues.add(`${fieldPath}: wire type ${wire}, expected ${expected}${packed ? " or packed 2" : ""}`);
    else if (payload && (map || child)) nested = audit(payload, fieldPath, issues, child, map ? field : null, signature);

    if (!signature) continue;
    const raw = Buffer.from(bytes.buffer, bytes.byteOffset + start, reader.pos - start);
    const part = nested === undefined ? raw.toString("hex") :
      `${raw.subarray(0, raw.length - payload.length).toString("hex")}[${nested}]`;
    if (map) {
      if (!maps.has(id)) maps.set(id, []);
      maps.get(id).push(part);
      order.push(`map:${id}`);
    } else {
      order.push(part);
    }
  }
  if (signature) return JSON.stringify([order, [...maps].map(([id, values]) => [id, values.sort()])]);
}

let failures = 0;
function verify(label, type, expected, encode) {
  const issues = new Set();
  try {
    const expectedSignature = audit(expected, type.name, issues, type, null, normalizeMaps);
    const encoded = encode();
    if (Buffer.compare(encoded, expected) === 0) {
      console.log(`${label}: ${issues.size ? "MISMATCH" : "OK"} (${expected.length} B)`);
    } else if (normalizeMaps && !issues.size && expectedSignature === audit(encoded, type.name, issues, type, null, true) && !issues.size) {
      console.log(`${label}: OK (${expected.length} B, map entries reordered)`);
    } else {
      let diff = 0;
      while (diff < Math.min(encoded.length, expected.length) && encoded[diff] === expected[diff]) diff++;
      issues.add(`re-encode differs at byte ${diff} (${expected.length} → ${encoded.length} B)`);
      console.log(`${label}: MISMATCH`);
    }
  } catch (error) {
    issues.add(error.message);
    console.log(`${label}: MISMATCH`);
  }
  if (issues.size) failures++;
  for (const issue of issues) console.log(`  ${issue}`);
  return !issues.size;
}

if (value("--request")) {
  const name = value("--request-type");
  if (!name) throw Error("--request-type is required with --request");
  const type = root.lookupType(name);
  const raw = JSON.parse(fs.readFileSync(value("--request"), "utf8"));
  const pairs = Array.isArray(raw) ? raw : raw.pairs;
  if (!pairs?.length) throw Error("request capture has no pairs");
  for (const pair of pairs) {
    const meta = { ...pair.meta };
    if (typeof meta.fb === "boolean") meta.fb = meta.fb ? 2 : 0;
    verify(`request ${pair.id ?? "?"}`, type, hexBytes(pair.plaintext_hex), () => type.encode(meta).finish());
  }
}

if (responseInputs.some(value)) {
  const name = value("--response-type");
  if (!name) throw Error("--response-type is required with response input");
  const type = root.lookupType(name);
  const history = options.has("--history") ? historyChecks(type) : null;
  function verifyResponse(label, bytes) {
    let decoded;
    const ok = verify(label, type, bytes, () => {
      decoded = type.decode(bytes);
      return type.encode(decoded).finish();
    });
    if (!ok || !history) return;
    try {
      history.compare(decoded);
    } catch (error) {
      console.error(`${label}: ${error.message}`);
      failures++;
    }
  }
  for (const hex of options.get("--response-hex") ?? []) verifyResponse("response hex", hexBytes(hex));
  for (const file of options.get("--response-dec-json") ?? []) {
    const entries = JSON.parse(fs.readFileSync(file, "utf8")).caps?.dec;
    if (!entries?.length) throw Error(`${file}: response JSON has no caps.dec`);
    for (const [index, entry] of entries.entries()) {
      const text = String(entry.type);
      if (!/^\d+(,\d+)*$/.test(text)) throw Error(`${file}: caps.dec[${index}] is not a byte array`);
      const bytes = text.split(",").map(Number);
      if (bytes.some((byte) => byte > 255)) throw Error(`${file}: caps.dec[${index}] contains an invalid byte`);
      verifyResponse(`${file}#${index}`, Buffer.from(bytes));
    }
  }
  for (const file of options.get("--response-wire") ?? []) {
    const pos = value("--pos-raw");
    if (!/^\d+$/.test(pos ?? "")) throw Error("--pos-raw is required with --response-wire");
    const { plain } = decodeSlotWire(fs.readFileSync(file), Number(pos));
    verifyResponse(file, plain);
  }
  history?.report();
}

if (failures) process.exitCode = 1;
