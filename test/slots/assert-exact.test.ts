import assert from "node:assert/strict";
import test from "node:test";
import { assertExact, assertSameFields } from "../../slots/tests/assertExact";

const label = "60-1.json sid=7081758627202356448";
const expected = { tid: "7081758627202356448", gd: { fs: null, wp: { 9: [0, 4] }, tw: 9.6 } };

test("完整行双向严格比较，包括序列化会吞掉的额外字段", () => {
  const row = { ...expected, gd: { ...expected.gd, history: { freeAt: 2 } } };
  assert.throws(() => assertExact(row, expected, label), (error: Error) => {
    assert.match(error.stack!, /60-1\.json sid=7081758627202356448 \$\.gd\.history 多余字段/);
    return true;
  });
  assert.throws(() => assertExact(expected, row, label), /\$\.gd\.history 缺少字段/);
  assert.throws(() => assertExact({ ...expected, extra: undefined }, expected, label), /\$\.extra 多余字段/);
  assert.throws(() => assertExact({ ...expected, gd: { ...expected.gd, fs: undefined } }, expected, label), /\$\.gd\.fs/);
  assert.throws(() => assertExact({ ...expected, gd: { ...expected.gd, tw: "9.6" } }, expected, label), /\$\.gd\.tw/);
  assert.throws(() => assertExact({ ...expected, gd: { ...expected.gd, wp: { 9: [4, 0] } } }, expected, label), /\$\.gd\.wp\.9\[0\]/);
  assert.throws(() => assertExact({ ...expected, gd: { ...expected.gd, wp: { 9: [0] } } }, expected, label), /\$\.gd\.wp\.9\.length/);
  assertExact({ gd: { tw: 9.6, wp: { 9: [0, 4] }, fs: null }, tid: expected.tid }, expected, label);
});

test("残页允许累计起点未知，但未知值所在字段不可缺失或夹带其他字段", () => {
  assertSameFields({ aw: 1, s: 3 }, { s: 3, aw: 500 }, label);
  assert.throws(() => assertSameFields({ s: 3 }, { s: 3, aw: 500 }, label), /aw 缺少字段/);
  assert.throws(() => assertSameFields({ s: 3, hidden: 1 }, { s: 3 }, label), /hidden 多余字段/);
});
