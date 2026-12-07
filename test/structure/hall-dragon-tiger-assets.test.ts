import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("Hall Dragon Tiger dealer 301 is a complete standalone PNG", () => {
  const image = fs.readFileSync(
    new URL("../../static/hall/l01/img/room/type/1003/characters/301.png", import.meta.url),
  );
  assert.deepEqual(image.subarray(0, 8), Buffer.from("89504e470d0a1a0a", "hex"));
  assert.ok(image.readUInt32BE(16) > 0 && image.readUInt32BE(20) > 0);
  assert.equal(image.toString("ascii", 12, 16), "IHDR");
  assert.equal(image.toString("hex", image.length - 12), "0000000049454e44ae426082");
});
