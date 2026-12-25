import { readFileSync } from "node:fs";
import { decodeSlotWire, encodeSlotWire, wirePosRaw } from "../../slots/src/core/pgEncryption";
import { SlotCommonResponse, SlotGameInfoRequest } from "../../slots/src/proto/48";

const host = "http://127.0.0.1:9748";
const pos = wirePosRaw(48);
const login = await fetch(`${host}/web-api/auth/session/v2/verifySession`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    gi: "48",
    btt: "2",
    pf: "2",
    otk: "local",
    tk: "null",
    l: "zh",
  }).toString(),
});
const cookie = login.headers.get("set-cookie")!.split(";")[0];
const { dt } = await login.json();
const req = SlotGameInfoRequest.create({
  atk: dt.tk,
  btt: 2,
  pf: 2,
  wk: "0_C",
});
const info = await fetch(`${host}/game-api/double-fortune/v4/GameInfo/Get`, {
  method: "POST",
  headers: { "content-type": "application/octet-stream", cookie },
  body: Buffer.from(encodeSlotWire(SlotGameInfoRequest.toBinary(req), 12, pos)),
});
const localBytes = new Uint8Array(await info.arrayBuffer());
const demoBytes = new Uint8Array(readFileSync("/tmp/demo-Get.bin"));
function decode(bytes: Uint8Array) {
  const { plain, marker } = decodeSlotWire(bytes, pos);
  const msg = SlotCommonResponse.fromBinary(plain, { readUnknownField: "throw" });
  return { marker, msg };
}
const local = decode(localBytes);
const demo = decode(demoBytes);
console.log("status", info.status, "markers", local.marker, demo.marker);
console.log("local keys", Object.keys(local.msg));
console.log("demo keys", Object.keys(demo.msg));
function walk(a: unknown, b: unknown, path = ""): string[] {
  const out: string[] = [];
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const localFields = a as Record<string, unknown>;
    const demoFields = b as Record<string, unknown>;
    for (const k of new Set([...Object.keys(localFields), ...Object.keys(demoFields)])) {
      if (!(k in localFields)) out.push(`missing-local ${path}${k}`);
      else if (!(k in demoFields)) out.push(`extra-local ${path}${k}`);
      else out.push(...walk(localFields[k], demoFields[k], `${path}${k}.`));
    }
  } else if (JSON.stringify(a) !== JSON.stringify(b)) {
    out.push(`diff ${path}: local=${JSON.stringify(a)?.slice(0, 80)} demo=${JSON.stringify(b)?.slice(0, 80)}`);
  }
  return out;
}
const diffs = walk(local.msg, demo.msg);
console.log(diffs.slice(0, 120).join("\n"));
console.log("total diffs", diffs.length);
