// 用真实报文校验 doc/协议/PG电子/wild-bounty-sd.proto 是否与线上字节一致。
//
//   node doc135/script/verify-proto-135.mjs
//
// 输入：doc135/script/traffic-135.json（posRaw + 若干条真实 wire，wire 用 slots/src/core/pgEncryption.ts 解回明文）
// 判定：
//   1) 明文用对应消息 decode 后 encode，必须逐字节回到明文；
//   2) 线上出现的每个 (字段号, wire type) 都必须在本文件里声明（packed 数字字段算 wire type 2）。
// 任一不满足即退出码 1。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { decodeSlotWire } from "../../../src/core/pgEncryption.ts";

const require = createRequire(import.meta.url);
const protobuf = require("protobufjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const PROTO = process.argv[2] ?? path.join(root, "doc/协议/PG电子/wild-bounty-sd.proto");
const TRAFFIC = path.join(here, "traffic-135.json");

const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(h.match(/../g).map((x) => Number.parseInt(x, 16)));

/** 走一遍线格式，返回出现的 (字段号, wire type) 列表与每个字段的原始载荷。 */
function scanWire(bytes) {
  const fields = [];
  let i = 0;
  while (i < bytes.length) {
    let key = 0;
    let shift = 0;
    for (;;) {
      const byte = bytes[i++];
      key |= (byte & 0x7f) << shift;
      shift += 7;
      if (!(byte & 0x80)) break;
      if (shift > 63) throw new Error("key varint 过长");
    }
    const fn = key >>> 3;
    const wt = key & 7;
    if (fn === 0) throw new Error("字段号为 0");
    if (wt === 0) {
      let value = 0n;
      let s = 0n;
      for (;;) {
        const byte = bytes[i++];
        value |= BigInt(byte & 0x7f) << s;
        s += 7n;
        if (!(byte & 0x80)) break;
      }
      fields.push({ fn, wt });
    } else if (wt === 1) {
      fields.push({ fn, wt });
      i += 8;
    } else if (wt === 5) {
      fields.push({ fn, wt });
      i += 4;
    } else if (wt === 2) {
      let len = 0;
      let s = 0;
      for (;;) {
        const byte = bytes[i++];
        len |= (byte & 0x7f) << s;
        s += 7;
        if (!(byte & 0x80)) break;
      }
      fields.push({ fn, wt });
      i += len;
    } else {
      throw new Error(`非法 wire type ${wt}（偏移 ${i}）`);
    }
    if (i > bytes.length) throw new Error("长度越界");
  }
  return fields;
}

const rootType = protobuf.parse(fs.readFileSync(PROTO, "utf8"), { keepCase: true }).root.resolveAll();
const types = {
  req: rootType.lookupType("pg.wild_bounty_sd.WildBountyShownDownBetRequest"),
  infoReq: rootType.lookupType("pg.wild_bounty_sd.SlotGameInfoRequest"),
  resp: rootType.lookupType("pg.wild_bounty_sd.SlotCommonResponse"),
};

/** 声明表：(字段号, wire type) -> 字段名。数字 repeated 允许 wire type 2（packed）。 */
function declaredPairs(type) {
  const set = new Map();
  for (const field of type.fieldsArray) {
    const base = field.map || field.type === "string" || field.type === "bytes" || field.resolvedType ? 2 :
      field.type === "double" ? 1 : field.type === "float" ? 5 : 0;
    set.set(`${field.id}/${base}`, `${field.name}:${field.type}`);
    if (field.repeated && base !== 2) set.set(`${field.id}/2`, `${field.name}: packed ${field.type}`);
  }
  return set;
}

const { posRaw, samples } = JSON.parse(fs.readFileSync(TRAFFIC, "utf8"));
const declared = Object.fromEntries(Object.entries(types).map(([key, type]) => [key, declaredPairs(type)]));

let failures = 0;
const fail = (msg) => {
  failures += 1;
  console.log(`  ✗ ${msg}`);
};

console.log(`proto: ${path.relative(root, PROTO)}`);
for (const sample of samples) {
  const wire = unhex(sample.wire_hex);
  const { plain, marker } = decodeSlotWire(wire, posRaw);
  const kind = sample.dir === "req" && sample.tag.endsWith("/GameInfo/Get") ? "infoReq" : sample.dir;
  const type = types[kind];
  console.log(`\n${sample.dir} ${sample.tag}  wire=${wire.length} plain=${plain.length} marker=${marker}`);

  if (plain.length !== wire.length - 1) fail("明文长度不等于 wire 长度减 1");

  let decoded;
  try {
    decoded = type.decode(plain);
  } catch (e) {
    fail(`decode 失败：${String(e).slice(0, 80)}`);
    continue;
  }
  const re = type.encode(decoded).finish();
  if (hex(re) !== hex(plain)) {
    let diff = -1;
    for (let i = 0; i < Math.min(re.length, plain.length); i += 1) if (re[i] !== plain[i]) { diff = i; break; }
    fail(`重编码不一致（${re.length} vs ${plain.length} B，首个差异偏移 ${diff === -1 ? "尾部" : diff}）`);
  }

  const table = declared[kind];
  const unknown = new Map();
  for (const field of scanWire(plain)) {
    if (!table.has(`${field.fn}/${field.wt}`)) unknown.set(`${field.fn}/${field.wt}`, true);
  }
  if (unknown.size) fail(`未声明字段：${[...unknown.keys()].join(", ")}`);
}

if (failures) {
  console.log(`\n失败 ${failures} 项`);
  process.exitCode = 1;
} else {
  console.log(`\n全部通过：${samples.length} 条报文 decode→encode 逐字节一致，无未声明字段`);
}
