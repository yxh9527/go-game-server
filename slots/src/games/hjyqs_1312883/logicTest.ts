import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { generateRound } from "../../core/round";
import { ProsperityFortuneTreeBetRequest as Request, SlotCommonResponse as Spin, type ProsperFtreeFreeSpin as Bonus } from "../../proto/1312883";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic, type Source } from "./logic";
import { advanceBonus, bonusLayout, drop, evaluate, hashResult, remaining, rollBonus } from "./utils";

type Faces = Record<number, number[]>;
type Layout = Pick<Bonus, "ntsp" | "gtsp"> & { left?: number };
type Row = Omit<SlotRecord["bd"][number], "gd"> & {
  gd: Pick<Spin, "sid" | "psid" | "st" | "nst" | "rl" | "aw" | "gm" | "cwc" | "ssaw" | "blb" | "bl" |
    "blab" | "np" | "tw" | "ctw" | "hashr" | "gwt"> & {
    orl: number[] | null;
    rns: number[][] | null;
    sps: Faces | null;
    fstc: Spin["fstc"] | null;
    fs: (Pick<Bonus, "s" | "ts" | "ctw" | "aw" | "ntsp" | "gtsp"> & {
      bts: Faces; abts: Faces; lntsp: Faces | null;
    }) | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };
type Input = Pick<Row["gd"], "rl" | "orl" | "sps"> & { bts?: Record<number, number[]> };
const request = Request.create({ id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2 });
const noRandom = (): never => assert.fail("回放不应额外抽取随机数");

class LogicTest extends Logic {
  private readonly input: Input;
  private readonly label: string;

  /** 回放只保存盘面和落下时的符号面，不保存中奖、累计面值或旋转次数。 */
  constructor(input: Input, label: string) {
    super();
    this.input = input;
    this.label = label;
  }

  /** sps 和 bts 是未加点的原生符号；同一图案有不同面值，不能仅凭 rl 区分。 */
  protected override genSymbol(source: Source, pos: number) {
    if (source === "base") return this.input.orl![pos];
    if (source === "refill") return this.input.rl[pos];
    const face = source === "scatter" ? this.input.sps?.[pos] : this.input.bts?.[pos];
    if (source === "bonus" && this.input.orl![pos] === -1) return 0;
    assert.ok(face, this.label);
    const index = config.faces.findIndex(([kind, value]) => kind === face[0] && value === face[1]);
    assert.ok(index > 0 && (source === "bonus" || index <= 5), this.label);
    return index;
  }

  /** 缺首时不构造前驱，独立调用正式判盘、落盘与奖金变换。无法恢复的前缀只核对相邻差额。 */
  fragment(row: Row, psid: string, before: Row | undefined, previous: Spin | undefined, priorLayout?: Layout) {
    const { gd, tid, bt, bl } = row;
    const { label } = this;
    const unit = Math.round(request.cs * 100) * request.ml;
    const bet = unit * config.baseBet;
    const delta = Math.round(bl * 100) - Math.round(gd.blb * 100);
    const state = Spin.create({
      sid: tid, psid, st: previous?.nst ?? gd.st, cs: request.cs, ml: request.ml, pf: request.pf, wk: request.wk,
      wt: "C", tbb: bet / 100, ge: [gd.st === config.free ? 2 : 1, 11],
    });
    const fstc = gd.fstc;
    assert.ok(fstc, label);
    assert.ok(Number.isFinite(gd.aw) && Number.isSafeInteger(gd.cwc), label);
    if (!before) for (const [stage, count] of Object.entries(fstc)) {
      assert.ok(stage === String(config.cascade) || stage === String(config.free), label);
      assert.ok(Number.isSafeInteger(count) && count > 0, label);
    }
    const depth = fstc[config.cascade] ?? 0;
    const turn = depth + (fstc[config.free] ?? 0);
    assert.equal(gd.gm, this.multiplier(depth), label);
    assert.ok(turn > 0 && fstc[gd.st] > 0, label);
    if (before) {
      const prev = before.gd;
      assert.equal(gd.st, prev.nst, label);
      assert.equal(gd.blb, prev.bl, label);
      assert.equal(Math.round(gd.aw * 100) - Math.round(prev.aw * 100), delta, label);
      assert.deepStrictEqual(fstc, { ...prev.fstc, [gd.st]: (prev.fstc![gd.st] ?? 0) + 1 }, label);
      assert.equal(gd.cwc, delta ? prev.cwc + 1 : 0, label);
    }
    let layout: Layout | undefined;
    if (gd.st === config.cascade) {
      if (previous) Object.assign(state, drop(previous, (pos) => this.genSymbol("refill", pos)));
      else {
        // 首张残盘缺少上次消除位置，只能核对补位是否为各轴前缀。
        state.rl = this.input.rl;
        assert.equal(gd.rns?.length, config.reels, label);
        for (const [col, fresh] of gd.rns!.entries()) {
          const start = col * (config.rows + 1);
          assert.ok(fresh.length <= config.rows, label);
          assert.deepStrictEqual(fresh, state.rl.slice(start, start + fresh.length), label);
        }
      }
      const raw = evaluate(state, unit, (pos) => this.genSymbol("scatter", pos));
      assert.equal(delta, raw * this.multiplier(depth), label);
      assert.equal(gd.ssaw, gd.aw, label);
      assert.ok(gd.cwc === 0 ? !raw : gd.cwc >= depth + 1, label);
    } else {
      assert.equal(gd.st, config.free, label);
      assert.ok(gd.fs && gd.orl, label);
      const fs = gd.fs;
      const locked = previous?.fs?.abts ?? previous?.rl ?? gd.orl.map((id, pos) => this.input.bts?.[pos] ? -1 : id);
      const { orl, bts } = rollBonus(locked, (pos) => this.genSymbol("bonus", pos));
      state.orl = orl;
      if (previous?.fs) {
        assert.equal(advanceBonus(state, previous.fs, bts, bet), delta, label);
      } else {
        // 缺触发盘时旧金币的原始面值不可知。仅用盘面复原锁格、红包次序和合并目标。
        const prefix: Layout = priorLayout ?? { ntsp: [], gtsp: [] };
        if (!previous && Array.isArray(locked)) {
          for (const [pos, id] of locked.entries()) {
            if (id === config.red) prefix.ntsp.push(pos);
            if (id === config.gold) prefix.gtsp.push(pos);
          }
        }
        const { rl, ntsp, gtsp, merges, increment, landed } = bonusLayout(orl, bts, prefix);
        const left = landed || priorLayout?.left !== undefined ? remaining(landed, priorLayout?.left ?? 0) : undefined;
        layout = { ntsp, gtsp, left };
        state.rl = rl;
        assertExact(Object.keys(fs).sort(), ["abts", "aw", "bts", "ctw", "gtsp", "lntsp", "ntsp", "s", "ts"], `${label}.gd.fs`);
        assert.deepStrictEqual(fs.ntsp, ntsp, label);
        assert.deepStrictEqual(fs.gtsp, gtsp, label);
        assert.deepStrictEqual(fs.bts, Object.fromEntries(Object.entries(bts).map(([k, v]) => [k, v.Value])), label);
        if (Object.keys(merges).length) assertSameFields(merges, fs.lntsp, `${label}.gd.fs.lntsp`);
        else assert.equal(fs.lntsp, null, label);
        assert.deepStrictEqual(Object.keys(fs.abts).map(Number), state.rl.flatMap((id, i) => id === -1 ? [] : [i]), label);
        let points = 0;
        for (const [key, [type, value]] of Object.entries(fs.abts)) {
          const pos = +key;
          assert.equal(fs.abts[pos].length, 2, label);
          assert.equal(type, state.rl[pos], label);
          const merged = merges[pos];
          if (merged) {
            const old = merged.reduce((sum, i) => sum + (bts[i]?.Value[1] ?? before!.gd.fs!.abts[i][1]), 0);
            assert.deepStrictEqual(fs.lntsp![pos], [config.gold, old], label);
          }
          const prior = fs.lntsp?.[pos] ?? bts[pos]?.Value ?? before?.gd.fs?.abts[pos];
          if (prior) assert.equal(value - prior[1], increment, label);
          assert.ok(Number.isInteger(value) && value > 0, label);
          points += value;
        }
        assert.equal(fs.ctw, points, label);
        assert.equal(fs.ts, config.freeSpins, label);
        assert.ok(Number.isSafeInteger(fs.s), label);
        if (left !== undefined) assert.equal(fs.s, left, label);
        else if (before) assert.equal(fs.s, before.gd.fs!.s - 1, label);
        else assert.ok(fs.s > 0 && fs.s < fs.ts, label);
        state.nst = left === 0 ? config.base : config.free;
        assert.equal(gd.nst, state.nst, label);
        assert.equal(delta, left === 0 ? points * bet : 0, label);
        assert.equal(fs.aw, delta / 100, label);
      }
      assert.equal(gd.rns, null, label);
      assert.equal(gd.ssaw, delta / 100, label);
      state.cwc = Number(state.nst === config.base);
      assert.equal(gd.cwc, state.cwc, label);
    }
    const actual = this.genRecord(state, bt);
    assertSameFields(actual, row, label);
    assertSameFields(actual.gd, gd, `${label}.gd`);
    // 前缀决定累计奖、倍率、连赢和奖金盘旧面值；首个连消的补位也只能按列核对。
    const { bl: _balance, twla: _net, gd: detail, ...header } = actual;
    const { bl: _bl, twla: _twla, gd: _gd, ...expectedHeader } = row;
    assertExact(header, expectedHeader, label);
    const { fs, rns, gm, ssaw, cwc, aw, fstc: _counts, blb, blab, bl: after, np, tw, ctw, hashr, gwt, ...rest } = gd;
    const { fs: bonus, rns: refill, gm: _gm, ssaw: _ssaw, cwc: _cwc, aw: _aw, fstc: _fstc, blb: _blb, blab: _blab,
      bl: _after, np: _np, tw: _tw, ctw: _ctw, hashr: _hashr, gwt: _gwt, ...computed } = detail;
    assertExact(computed, rest, `${label}.gd`);
    if (!layout) assertExact(bonus, fs, `${label}.gd.fs`);
    if (previous || gd.st !== config.cascade) assertExact(refill, rns, `${label}.gd.rns`);
    assert.equal(row.twla, delta / 100, label);
    assert.deepStrictEqual([after, blab, np, tw, ctw, hashr, gwt],
      [bl, blb, delta / 100, delta / 100, delta / 100, hashResult(state, turn, bet, delta), this.grade(delta, bet)], label);
    return { state, layout, delta };
  }
}

const game = new Logic();
const store = new MemoryStore();
const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^1312883-.*\.json$/.test(name)).sort();
assert.ok(files.length);
const ids = new Set<string>();
let groups = 0, paid = 0, cascades = 0, bonus = 0, partial = 0, missingHeads = 0, missingTails = 0;
for (const name of files) {
  const capture: { gid: string; counts: { groups: number; bets: number }; groups: Group[] } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(capture.gid, String(config.id), name);
  assert.equal(capture.groups.length, capture.counts.groups, name);
  const initialCount = ids.size;
  let balance = 10_000_000;
  for (const group of capture.groups.reverse()) {
    const first = group.bd[0];
    const label = `${name} sid=${first.tid}`;
    const missing = first.tid !== group.tid;
    let prior = await store.locked(name, async (raw) => raw ? Spin.fromBinary(Buffer.from(raw, "base64")) : undefined);
    let fragment: Spin | undefined, layout: Layout | undefined, start: Spin | undefined;
    let debit = 0, credited = 0;
    const startBalance = balance;
    if (missing) {
      missingHeads++;
      assert.ok(Number.isSafeInteger(group.bt) && group.bt < first.bt, label);
      assert.notEqual(first.gd.st, config.base, label);
      balance = Math.round(first.gd.blb * 100);
    } else {
      assert.equal(group.bt, first.bt, label);
      if (!prior && ids.size !== initialCount) balance = Math.round(first.gd.blb * 100);
      prior ??= game.gameInfo(balance);
    }
    for (const [i, row] of group.bd.entries()) {
      const { tid, gd, bt } = row;
      const context = `${name} sid=${tid}`;
      assert.ok(!ids.has(tid), context);
      ids.add(tid);
      assert.equal(gd.sid, tid, context);
      assert.equal(gd.psid, group.tid, context);
      assert.equal(gd.blb, balance / 100, context);
      if (i) assert.ok(bt >= group.bd[i - 1].bt, context);
      const logic = new LogicTest({ rl: gd.rl, orl: gd.orl, sps: gd.sps, bts: gd.fs?.bts }, context);
      if (missing) {
        const part = logic.fragment(row, group.tid, group.bd[i - 1], fragment, layout);
        layout = part.layout;
        fragment = part.state;
        start ??= fragment;
        credited += part.delta;
        balance += part.delta;
        assert.equal(Math.round(gd.aw * 100), balance - startBalance + Math.round(request.cs * 100) * request.ml * config.baseBet, context);
        partial++;
      } else {
        const accepted = logic.accept({ ...request, id: prior!.sid }, prior!);
        const { state, payout } = accepted.draw(tid, balance - accepted.debit, noRandom);
        assertExact(logic.genRecord(state, bt), row, context);
        assert.equal(accepted.debit / 100, row.tba, context);
        assert.equal((payout - accepted.debit) / 100, row.twla, context);
        balance += payout - accepted.debit;
        credited += payout;
        debit += accepted.debit;
        start ??= state;
        prior = state;
      }
      assert.equal(row.bl, balance / 100, context);
      if (gd.st === config.base) paid++;
      else if (gd.st === config.cascade) cascades++;
      else bonus++;
    }
    const last = missing ? fragment! : prior!;
    const ge = game.events(start!, group.bd.length, last);
    const { bd, bt: _time, ...summary } = group;
    assertExact({
      tid: start!.psid, gid: config.id, cc: "PGC", ge, mgcc: 0, fscc: 0,
      gtba: debit / 100, gtwa: credited / 100, gtwla: (credited - debit) / 100,
    }, summary, label);
    if (bd.at(-1)!.gd.nst !== config.base) missingTails++;
    // 主转跨局只继承前驱编号和连赢。缺首组结束时，这两项均可在片段内独立确定。
    const checkpoint = game.complete(last) ? Buffer.from(Spin.toBinary(last)).toString("base64") : null;
    await store.locked(name, (_, save) => save(checkpoint));
    groups++;
  }
  assert.equal(ids.size - initialCount, capture.counts.bets, name);
}
await store.close();

const initial = game.gameInfo(10_000_000);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = game.accept({ ...request, cs: coin / 100, ml }, initial);
    assert.equal(accepted.debit, coin * ml * 20);
    const { state, payout } = accepted.draw("1", 0, (n) => n - 1);
    assert.equal(payout, 4096 * 10 * coin * ml);
    assert.deepStrictEqual(game.genRecord(state, 1).gd.snww, { 13: 4096 });
    assert.equal(state.nst, config.cascade);
    assert.equal(state.gwt, 4);
    assert.throws(() => game.accept({ ...request, id: state.sid, ml: ml === 1 ? 2 : 1 }, state), /FREE_STAKE_LOCKED/);
  }
}
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 1.5 }, { ml: 0 }, { ml: 11 }, { fb: 2 }]) {
  assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(game, request, initial, 1199, 0, () => "1", noRandom), /INSUFFICIENT_BALANCE/);
const trigger = game.accept(request, initial).draw("1", 0, () => 0).state;
assert.equal(trigger.nst, config.free);
assert.equal(trigger.sc, 8);
assert.throws(() => game.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => game.accept({ ...request, id: "1", ml: 1 }, trigger), /FREE_STAKE_LOCKED/);
const free = game.accept({ ...request, id: "1" }, trigger);
assert.equal(free.debit, 0);
const next = free.draw("2", 0, () => 0);
assert.deepStrictEqual(free.draw("2", 0, () => 0), next);
assert.equal(next.state.fs?.s, 2);
assert.equal(next.state.psid, "1");
assert.deepStrictEqual(game.genRecord(Spin.fromBinary(Spin.toBinary(next.state)), 0), game.genRecord(next.state, 0));
let serial = 0;
const plan = generateRound(game, request, initial, 1200, 0, () => String(++serial), () => 0);
assert.equal(plan.spins.length, 4);
assert.equal(plan.debit, 1200);
assert.equal(plan.reserve, 8 * 1200);
assert.equal(plan.spins.at(-1)!.state.bl, 96);
// 三个红包先合成一格，直接落下的金红包和合成金红包在后续空转继续生效。
const landed = new LogicTest({
  rl: [], sps: null,
  orl: [1,1,1,1, 3,3,3,4, -1,-1,-1,-1, -1,-1,-1,-1, -1,-1,-1,-1, 1,1,1,1],
  bts: { 4: [3,0], 5: [3,0], 6: [3,0], 7: [4,0] },
}, "红包合并").accept({ ...request, id: "1" }, trigger).draw("2", 0, noRandom).state;
assert.deepStrictEqual(landed.rl.slice(4, 8), [-1, -1, 4, 4]);
assert.deepStrictEqual(landed.fs?.gtsp, [7, 6]);
assert.equal(landed.fs?.ctw, 28);
assert.equal(landed.fs?.s, 3);
const after = game.accept({ ...request, id: "2" }, landed).draw("3", 0, () => 0).state;
assert.equal(after.fs?.ctw, 48);
assert.deepStrictEqual(after.fs?.ntsp, []);
assert.equal(after.fs?.s, 2);
assert.equal(landed.fs?.abts[6].Value[1], 2);
console.log({ files: files.length, groups, spins: ids.size, paid, cascades, bonus, partial, missingHeads, missingTails });
