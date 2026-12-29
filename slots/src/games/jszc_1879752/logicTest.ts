import assert from "node:assert/strict";
import { assertExact } from "../../../tests/assertExact";
import { readFileSync, readdirSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import { FortuneSnakeBetRequest, SlotGameInfoResponse } from "../../proto/1879752";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";

const request = FortuneSnakeBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2 });
const initialCents = 10_000_000;
const high = (n: number) => n - 1;
const low = () => 0;

class LogicTest extends Logic {
  private readonly boards: number[][];

  /** 测试只提供原始符号序列，不读取历史的触发标志、所选符号、金额或计数器。 */
  constructor(boards: number[][]) {
    super();
    this.boards = boards;
  }

  /** 替换停轴来源，判线、留符、结算和历史仍走正式实现。 */
  protected override genSymbol() {
    return this.boards;
  }
}

type Detail = Omit<SlotRecord["bd"][number], "gd"> & { gd: Pick<SlotGameInfoResponse, "rl" | "it"> };
type Capture = { counts: { groups: number; bets: number }; groups: (Omit<SlotRecord, "bd"> & { bd: Detail[] })[] };
const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^1879752-\d+\.json$/.test(name));
assert.ok(files.length > 0);
const ids = new Set<string>();
let paid = 0, multiplied = 0, full = 0, teasers = 0;
const store = new MemoryStore();
for (const name of files) {
  const { counts, groups }: Capture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  const start = ids.size;
  assert.equal(groups.length, counts.groups, name);
  for (const group of groups.reverse()) {
    const { bd } = group;
    const label = `${name} sid=${group.tid}`;
    const game = new LogicTest(bd.map(({ gd }) => gd.rl));
    const previous = await store.locked(name, async (raw) => raw
      ? SlotGameInfoResponse.fromBinary(Buffer.from(raw, "base64"))
      : game.gameInfo(initialCents));
    const input = { ...request, id: previous.sid };
    const cents = Math.round(previous.bl * 100);
    let cursor = 0;
    const plan = generateRound(game, input, previous, cents, bd[0].bt, () => {
      assert.ok(cursor < bd.length, `${label} 多生成一把`);
      return bd[cursor++].tid;
    }, high);
    assert.equal(plan.spins.length, bd.length, label);
    const first = plan.spins[0].state;
    const last = plan.spins.at(-1)!.state;
    assert.equal(first.sid, first.psid, label);
    assert.ok(game.complete(last), label);
    const records: Detail[] = [];
    let total = 0;
    for (const [i, { state, payout }] of plan.spins.entries()) {
      const expected = bd[i];
      const context = `${name} sid=${expected.tid}`;
      assert.ok(!ids.has(state.sid), context);
      ids.add(state.sid);
      assert.equal(state.psid, group.tid, context);
      assert.equal(state.st, i ? plan.spins[i - 1].state.nst : previous.nst, context);
      assert.equal(state.blb, i ? plan.spins[i - 1].state.bl : previous.bl, context);
      assert.equal(state.tw, payout / 100, context);
      // 经过 JSON 检查点再生成历史，确保 itr 和整局事件不依赖内存中的候选盘序列。
      const record = game.genRecord(state, expected.bt);
      assertExact(game.genRecord(JSON.parse(JSON.stringify(state)), expected.bt), record, `${context} 检查点`);
      const variants = [record];
      if (bd.length === 1 && !state.irfs) {
        // isTeaser 是独立随机位：相同 rl 的 2133749386822286848 与 2133753614957542912 取值相反。
        // 无条件用两个固定随机源生成全集，只允许 it 不同，绝不根据样本选择开奖输入或下一状态。
        const other = game.accept(input, previous).draw(state.sid, cents - plan.debit, low);
        const teaser = game.genRecord(other.state, expected.bt);
        assert.equal(record.gd.it, false, context);
        assertExact(teaser, { ...record, gd: { ...record.gd, it: true } }, context);
        variants.push(teaser);
      }
      const actual = variants.find(({ gd }) => gd.it === expected.gd.it);
      assert.ok(actual, context);
      assertExact(actual, expected, context);
      records.push(actual);
      if (actual.gd.it) teasers++;
      if (state.gm) multiplied++;
      if (state.irfs) full++;
      total += payout;
    }
    assert.equal(plan.reserve, total - plan.spins[0].payout, label);
    assert.equal(last.bl, (cents - plan.debit + total) / 100, label);
    assertExact({
      tid: first.sid, gid: config.id, cc: "PGC", bt: plan.spins[0].bt,
      gtba: plan.debit / 100, gtwa: total / 100, gtwla: (total - plan.debit) / 100,
      ge: game.events(JSON.parse(JSON.stringify(first)), plan.spins.length), mgcc: 0, fscc: 0, bd: records,
    }, group, label);
    await store.locked(name, (_, save) => save(Buffer.from(SlotGameInfoResponse.toBinary(last)).toString("base64")));
    paid++;
  }
  assert.equal(ids.size - start, counts.bets, name);
}
await store.close();

const logic = new Logic();
const initial = logic.gameInfo(initialCents);
assert.equal(initial.ci?.mxl, 10);
assert.equal(initial.ci?.maxwm?.Value, 5000);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = logic.accept({ ...request, cs: coin / 100, ml }, initial);
    assert.equal(accepted.debit, coin * ml * 10);
    const { state, payout } = accepted.draw("1", 0, high);
    assert.equal(payout, coin * ml * 30);
    assert.equal(state.gwt, 1);
    assert.equal(state.gm, 0);
    assert.equal(state.lw[10], coin * ml * 3 / 100);
    assert.deepStrictEqual(state.wp[10].Value, [2, 7, 10]);
    assert.deepStrictEqual(accepted.draw("1", 0, high).state, state);
  }
}
for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { ab: 1 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(logic, request, initial, 599, 0, () => "1", high), /INSUFFICIENT_BALANCE/);
const allWild = [0, 0, 0, 99, 0, 0, 0, 0, 0, 0, 0, 99];
const max = new LogicTest([allWild]).accept(request, initial).draw("1", 0, high);
assert.equal(max.payout, 600 * 5000);
assert.equal(max.state.imw, true);
assert.equal(max.state.irfs, true);
assert.equal(max.state.gm, 10);
assert.equal(max.state.lw[1], 300);
assert.equal(max.state.nst, 1);
const partial = [7, 7, 7, 99, 0, 0, 0, -1, 7, 7, 7, 99];
const completed = [7, 7, 7, 99, 0, 0, 0, 0, 7, 7, 7, 99];
const feature = new LogicTest([partial, completed]);
const trigger = feature.accept(request, initial).draw("1", 0, high).state;
assert.equal(trigger.nst, 4);
assert.equal(trigger.tw, 0);
assert.equal(trigger.lw[1], 1.8);
assert.throws(() => feature.accept(request, trigger), /STALE_SPIN/);
for (const change of [{ ml: 3 }, { cs: 0.1 }]) {
  assert.throws(() => feature.accept({ ...request, ...change, id: "1" }, trigger), /FREE_STAKE_LOCKED/);
}
const next = feature.accept({ ...request, id: "1" }, trigger);
assert.equal(next.debit, 0);
const end = next.draw("2", 0, high).state;
assert.equal(end.psid, "1");
assert.equal(end.tw, 180);
assert.equal(end.irfs, true);
assert.deepStrictEqual(feature.events(trigger, 2), [2, 3, 11]);
assert.deepStrictEqual(feature.genRecord(SlotGameInfoResponse.fromBinary(SlotGameInfoResponse.toBinary(end)), 1), feature.genRecord(end, 1));
const changed = new LogicTest([partial, completed.with(0, -1)]);
assert.throws(() => generateRound(changed, request, initial, 600, 0, () => "1", high), /HELD_SYMBOL_CHANGED/);

// 固定种子的多档整局回归，跨档比较归一化派彩，覆盖真实生成器和预占金额。
let reference: number | undefined;
for (const [cs, ml] of [[0.03, 1], [0.3, 2], [0.9, 10]]) {
  let seed: number = config.id, serial = 0, debit = 0, win = 0;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 2 ** 32);
  };
  let previous = initial;
  for (let i = 0; i < 2000; i++) {
    const plan = generateRound(logic, { ...request, id: previous.sid, cs, ml }, previous,
      Math.round(previous.bl * 100), i, () => String(++serial), random);
    debit += plan.debit;
    win += plan.spins[0].payout + plan.reserve;
    previous = plan.spins.at(-1)!.state;
    assert.equal(previous.bl, (initialCents + win - debit) / 100);
    assert.ok(logic.complete(previous));
  }
  assert.ok(serial > 2000);
  reference ??= win / debit;
  assert.equal(win / debit, reference);
  console.log({ cs, ml, rounds: 2000, spins: serial, debit, win, rtp: reference, target: "未提供" });
}
console.log({ files: files.length, paid, spins: ids.size, respins: ids.size - paid, multiplied, full, teasers });
