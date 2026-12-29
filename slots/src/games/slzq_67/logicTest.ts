import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { ShaolinSoccerBetRequest, SlotCommonResponse, type ShaolinSoccerFreeSpin } from "../../proto/67";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";
import { isPlayer } from "./utils";

const request = ShaolinSoccerBetRequest.create({
  id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2,
});

/** 回放只能消耗历史原盘，不能补抽随机数。 */
function noRandom(): never {
  assert.fail("unexpected draw");
}

class LogicTest extends Logic {
  private readonly symbols: number[];

  /** 只接收原始符号，不注入转换、赔付或进度。 */
  constructor(symbols: number[]) {
    super();
    this.symbols = symbols;
  }

  /** 以转换前的盘面替换停轴来源。 */
  protected override genSymbol() {
    return this.symbols;
  }

  /** 缺少选择行但保留尾把时，用唯一球员和尾段长度定位首个可见免费盘。累计仅从本段起算。 */
  tailStart(sid: string, psid: string, cents: number, length: number, label: string) {
    const player = this.symbols.find(isPlayer);
    assert.ok(player, label);
    const total = config.freeSpins[config.players.findIndex((p) => p === player)];
    assert.ok(length <= total, label);
    return this.settle(request, sid, cents, this.genSymbol(), {
      st: config.free, psid, player, freeIndex: total - length + 1,
      aw: 0, freeWin: 0, cwc: 0, pcwc: 0,
    });
  }
}

type Row = SlotRecord["bd"][number] & {
  gd: Pick<SlotCommonResponse, "st" | "rl" | "psid" | "blb" | "tw" | "aw" | "cwc" | "pcwc"> & {
    orl: number[] | null;
    fs: ShaolinSoccerFreeSpin | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };

/** 缺失前缀时比较可见段的累计增量；不把样本的累计或连赢次数送入下一把。 */
function compare(
  actual: Row, expected: Row, label: string, previous: Row | undefined,
  missingBase: boolean, missingFree: boolean, unknownStreak: boolean, unknownPaidStreak: boolean,
) {
  if (!missingBase && !unknownStreak) {
    assertExact(actual, expected, label);
    return;
  }
  const a = actual.gd, b = expected.gd;
  assertSameFields(a, b, `${label}.gd`);
  const omit = new Set<string>();
  if (missingBase) {
    assert.ok(b.aw >= b.fs!.aw, label);
    if (previous) assert.equal(b.aw - previous.gd.aw, a.tw, label);
    if (missingFree) {
      if (previous) assert.equal(b.fs!.aw - previous.gd.fs!.aw, a.tw, label);
      else assert.ok(b.fs!.aw >= a.tw, label);
      const { aw: _left, ...actualFs } = a.fs!;
      const { aw: _right, ...expectedFs } = b.fs!;
      assertExact(actualFs, expectedFs, label);
      omit.add("fs");
    }
    omit.add("aw");
  }
  if (unknownStreak) {
    // 首次未中奖即重新对齐；此前若仍连赢，只能核实连续两把的增量。
    assert.ok(b.cwc >= a.cwc, label);
    if (previous) assert.equal(b.cwc - previous.gd.cwc, 1, label);
    omit.add("cwc");
    if (unknownPaidStreak) {
      assert.ok(b.pcwc >= a.pcwc && b.pcwc <= expected.gd.cwc, label);
      if (previous) assert.equal(b.pcwc - previous.gd.pcwc, 1, label);
      omit.add("pcwc");
    }
  }
  const comparable = (row: Row) => ({
    ...row, gd: Object.fromEntries(Object.entries(row.gd).filter(([key]) => !omit.has(key))),
  });
  assertExact(comparable(actual), comparable(expected), label);
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^67-.*\.json$/.test(name));
assert.ok(files.length);
const logic = new Logic();
const ids = new Set<string>();
let paid = 0, selections = 0, free = 0, transformed = 0, incomplete = 0, fullRows = 0;
for (const name of files) {
  const { groups, counts }: { groups: Group[]; counts: { groups: number; bets: number } } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  const before = ids.size;
  let prior: SlotCommonResponse | undefined;
  let last: Row | undefined;
  let unknownStreak = false, unknownPaidStreak = false;
  for (const group of groups.reverse()) {
    const head = group.bd[0];
    const label = `${name} sid=${head.tid}`;
    const fragment = head.tid !== group.tid;
    const freeTail = fragment && head.gd.st === config.free;
    // 断页的时间间隔为 260 秒以上，连续记录均小于 24 秒。缺尾后的下局也重新建立钱包基线。
    const gap = last && group.bt - last.bt > 60_000;
    if (!prior || gap || !logic.complete(prior)) {
      unknownPaidStreak = !prior ? head.gd.blb !== 100_000 : !!gap;
      unknownStreak = !!prior || unknownPaidStreak;
      prior = logic.gameInfo(Math.round(head.gd.blb * 100));
      last = undefined;
    }
    if (fragment && !freeTail) {
      // 选择行原样保留触发盘，能用上组余额完整重算未收录的付费把；不将其计入本页金额。
      assert.equal(head.gd.st, config.selection, label);
      const trigger = new LogicTest(head.gd.rl).accept({ ...request, id: prior.sid }, prior);
      prior = trigger.draw(group.tid, Math.round(prior.bl * 100) - trigger.debit, noRandom).state;
      assert.equal(prior.nst, config.selection, label);
    }
    let first: SlotCommonResponse | undefined;
    let debit = 0, payout = 0, missingFree = false;
    for (const [i, row] of group.bd.entries()) {
      const { tid, bt, gd } = row;
      const where = `${name} sid=${tid}`;
      assert.ok(!ids.has(tid), where);
      ids.add(tid);
      assert.equal(gd.psid, group.tid, where);
      const game = new LogicTest(gd.orl ?? gd.rl);
      let spin: { state: SlotCommonResponse; payout: number };
      if (freeTail && !i) {
        spin = game.tailStart(tid, group.tid, Math.round(gd.blb * 100), group.bd.length, where);
        missingFree = spin.state.fstc[config.free] > 1;
        unknownStreak = missingFree;
        unknownPaidStreak = false;
        last = undefined;
      } else {
        // 选项作为请求输入，由首个免费盘中唯一的球员确认，不读取响应 ss 或免费计数器。
        const ps = prior.nst === config.selection ? group.bd[i + 1].gd.rl.find(isPlayer) : 0;
        assert.notEqual(ps, undefined, where);
        const accepted = game.accept({ ...request, id: prior.sid, ps: ps! }, prior);
        spin = accepted.draw(tid, Math.round(prior.bl * 100) - accepted.debit, noRandom);
        debit += accepted.debit;
      }
      const { state } = spin;
      first ??= state;
      if (!spin.payout) unknownStreak = unknownPaidStreak = false;
      if (!freeTail && !unknownStreak) fullRows++;
      compare(game.genRecord(state, bt), row, where, last, freeTail, missingFree,
        unknownStreak, unknownPaidStreak);
      payout += spin.payout;
      if (state.st === config.base) paid++;
      if (state.st === config.selection) selections++;
      if (state.st === config.free) free++;
      if (state.stp.length) transformed++;
      last = row;
      prior = state;
    }
    if (fragment || !logic.complete(prior)) incomplete++;
    if (freeTail) assert.ok(logic.complete(prior), label);
    const { bd, bt, ...summary } = group;
    if (fragment) assert.ok(bt < head.bt, label);
    else assert.equal(bt, head.bt, label);
    assertExact({
      tid: first!.psid, gid: config.id, cc: "PGC", gtba: debit / 100, gtwa: payout / 100,
      gtwla: (payout - debit) / 100,
      ge: logic.events(first!, bd.length), mgcc: 0, fscc: 0,
    }, summary, label);
  }
  assertExact({ groups: groups.length, bets: ids.size - before }, counts, name);
}

const initial = logic.gameInfo(10_000_000);
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = logic.accept({ ...request, cs: c / 100, ml }, initial);
    assert.equal(accepted.debit, c * ml * 25);
    const { state, payout } = accepted.draw("1", 0, () => 0);
    assert.equal(state.nst, config.selection);
    assert.equal(state.tw, payout / 100);
    assert.equal(state.bl, state.tw);
    assert.equal(state.tbb, accepted.debit / 100);
    assert.equal(state.lw[2], (c * ml * 1000) / 100);
  }
}
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 0 }, { ml: 1.5 }, { ml: 11 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => logic.accept({ ...request, ps: 2 }, initial), /INVALID_PLAYER_SELECTION/);
const full = new LogicTest([2,2,2,2, 3,3,3,3, 6,6,6,6, 4,4,4,4, 5,5,5,5]);
const converted = full.accept(request, initial).draw("1", 0, noRandom).state;
assert.deepStrictEqual(converted.rl, Array(20).fill(6));
assert.deepStrictEqual(converted.stp, Array.from({ length: 20 }, (_, i) => i));
assert.equal(converted.tw, 2250);
assert.equal(converted.gwt, 4);
assert.equal(converted.orl[0], 2);
assert.deepStrictEqual(logic.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(converted)), 0),
  logic.genRecord(converted, 0));

let counter = 0;
/** 按生成顺序分配互不重复的测试编号。 */
function sid() {
  return String(++counter);
}
assert.throws(() => logic.planRound(request, initial, 1499, 0, sid, noRandom), /INSUFFICIENT_BALANCE/);
const plan = logic.planRound(request, initial, 1500, 100, sid, () => 0);
const trigger = plan.spins[0].state;
assert.ok(plan.choice);
assert.equal(trigger.nst, 31);
assert.equal(trigger.fs, undefined);
assert.equal(trigger.wp[1], undefined);
assert.throws(() => logic.accept(request, trigger), /STALE_SPIN/);
const select = { ...request, id: trigger.sid, ps: 2 };
for (const ps of [0, 1, 2.5, 7, NaN]) {
  assert.throws(() => logic.accept({ ...select, ps }, trigger), /INVALID_PLAYER_SELECTION/);
}
assert.throws(() => logic.choose(plan, 101, { ...select, cs: 0.9 }), /FREE_STAKE_LOCKED/);
assert.throws(() => logic.choose(plan, 30_099), /SELECTION_PENDING/);
const automatic = logic.choose(plan, 30_100);
assert.equal(automatic.spins[1].state.ias, true);
assert.equal(automatic.spins[1].state.ss, 2);
assert.deepStrictEqual(logic.choose(plan, 30_100), automatic);
assert.deepStrictEqual(logic.choose(plan, 30_101, { ...select, ps: 6 }).spins[1].state, automatic.spins[1].state);
let maximum = 0;
for (const [ps, count] of [[2, 4], [3, 6], [4, 8], [5, 10], [6, 12]]) {
  const chosen = logic.choose(plan, 30_100, { ...select, ps });
  const choice = chosen.spins[1].state;
  assert.equal(choice.ias, false);
  assert.equal(choice.ss, ps);
  assert.deepStrictEqual(choice.rl, trigger.rl);
  assert.equal(choice.tw, 0);
  assert.equal(choice.aw, trigger.tw);
  assert.equal(choice.fs?.s, count);
  assert.throws(() => logic.choose(chosen, 30_101), /INVALID_SPIN_STATE/);
  assert.throws(() => logic.accept({ ...request, id: choice.sid, ml: 3 }, choice), /FREE_STAKE_LOCKED/);
  assert.throws(() => logic.accept({ ...select, id: choice.sid }, choice), /INVALID_PLAYER_SELECTION/);
  assert.equal(chosen.spins.length, count + 2);
  let total = 0;
  for (const { state, payout } of chosen.spins.slice(2)) {
    assert.equal(state.tb, 0);
    assert.equal(state.psid, trigger.sid);
    assert.equal(state.st, 32);
    assert.ok(state.rl.every((s) => s === ps || s === 0));
    assert.equal(state.stp.length, 0);
    total += payout;
    assert.equal(state.fs?.aw, total / 100);
    assert.equal(state.bl, (total + plan.spins[0].payout) / 100);
  }
  maximum = Math.max(maximum, total);
  assert.equal(chosen.reserve, plan.reserve);
  const final = chosen.spins.at(-1)!.state;
  assert.equal(final.fs?.s, 0);
  assert.ok(logic.complete(final));
  assert.equal(logic.accept({ ...request, id: final.sid }, final).debit, 1500);
  assert.deepStrictEqual(logic.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(final)), 0),
    logic.genRecord(final, 0));
}
assert.equal(plan.reserve, maximum);
console.log({ files: files.length, rows: ids.size, fullRows, paid, selections, free, transformed, incomplete });
