import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { SlotCommonResponse, FortuneDragonBetRequest } from "../../proto/1695365";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { evaluate, historyDetail, multiplierResult, type HistoryDetail } from "./utils";
import { Logic } from "./logic";

type SampleDetail = HistoryDetail;
type SampleSpin = Omit<SlotRecord["bd"][number], "gd"> & { gd: SampleDetail };
type SampleGroup = Omit<SlotRecord, "bd"> & { bd: SampleSpin[] };
type Capture = { groups: SampleGroup[]; counts: { groups: number; bets: number } };

const request = FortuneDragonBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, btt: 2, wk: "0_C" });
const lastRandom = (n: number) => n - 1;

/** 只从当前历史行注入盘面、倍数轴和独立预告，不注入奖金、状态或计数器。 */
class LogicTest extends Logic {
  private readonly rows: SampleDetail[];
  private index = 0;

  constructor(rows: SampleDetail[]) {
    super();
    this.rows = rows;
  }

  /** 提供历史记录中的原始九格符号，并由倍数轴形状判断是否为金龙盘。 */
  protected override genSymbol() {
    const row = this.rows[this.index];
    assert.ok(row, "缺少下一把盘面");
    return { rl: [...row.rl], dragon: row.mf.mt.length >= 3 };
  }

  /** 只注入倍数轴原值，生效格和总倍数由正式逻辑重算。 */
  protected override genMultiplier() {
    const row = this.rows[this.index++];
    assert.ok(row, "缺少下一把倍数轴");
    return multiplierResult(row.mf.mt);
  }

  /** 预告只来自样本的展示字段，不参与输赢和状态计算。 */
  protected override genTease() {
    const row = this.rows[this.index - 1];
    assert.ok(row, "缺少下一把预告");
    return row.it;
  }
}

/** 比较缺少前置状态的单把盘面；只断言当前盘面可以重建的结果字段。 */
function compareFragment(row: SampleDetail, label: string) {
  const turn = Number(row.hashr.slice(0, row.hashr.indexOf(":")));
  const unit = Math.round(row.cs * 100) * row.ml;
  const { mf, gm } = multiplierResult(row.mf.mt);
  assertExact(mf, row.mf, label);
  assert.equal(gm, row.gm, label);
  const result = evaluate(row.rl, unit, gm, turn, 0);
  const expectedWp = row.wp;
  const expectedLw = row.lw;
  assertExact(result.wp, expectedWp ? Object.fromEntries(Object.entries(expectedWp).map(([key, value]) => [key, { Value: value }])) : {}, label);
  assertExact(result.lw, expectedLw ?? {}, label);
  assert.equal(result.rwsp || null, row.rwsp ? JSON.stringify(row.rwsp).replace(/:(\d+)(?=[,}])/g, ":$1.0") : null, label);
  assert.equal(result.hashr, row.hashr, label);
  assert.equal(result.gwt, row.gwt, label);
  assert.equal(result.payout / 100, row.tw, label);
  assert.equal(result.payout / 100, row.ctw, label);
  assert.equal(result.payout / 100, row.np, label);
}

/** 逐文件、逐局、逐把重放正式 Logic；不完整局只比较可由当前盘面重建的字段。 */
async function replay() {
  const dir = new URL("../../../testData/", import.meta.url);
  const files = readdirSync(dir).filter((name) => /^1695365-\d+\.json$/.test(name)).sort();
  assert.ok(files.length === 8, "1695365 样本文件不完整");
  const ids = new Set<string>();
  let spins = 0;
  let paid = 0;
  let fragments = 0;
  const store = new MemoryStore();
  try {
    for (const name of files) {
      const capture = JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Capture;
      let previous: SlotCommonResponse | undefined;
      let countersKnown = true;
      for (const group of capture.groups.slice().reverse()) {
        const first = group.bd[0];
        const incompleteHead = first.tid !== group.tid;
        const incompleteTail = first.gd.st === config.free || group.bd.at(-1)!.gd.nst === config.free;
        const label = `${name} sid=${first.tid}`;
        const { bd, bt, ...summary } = group;
        const before = ids.size;
        assert.ok(incompleteHead ? bt < first.bt : bt === first.bt, label);
        if (incompleteHead) {
          fragments++;
          let payout = 0;
          const fields = historyDetail(SlotCommonResponse.create());
          for (const [index, row] of bd.entries()) {
            const where = `${name} sid=${row.tid}`;
            const { gd } = row;
            assertSameFields(gd, fields, `${where}.gd`);
            compareFragment(gd, where);
            assert.equal(gd.sid, row.tid, where);
            assert.equal(gd.psid, group.tid, where);
            assert.equal(gd.st, config.free, where);
            const remaining = bd.length - index - 1;
            assert.equal(gd.nst, remaining ? config.free : config.base, where);
            assertExact(gd.fstc, { [config.free]: config.fortuneSpins - remaining - 1 }, where);
            assertExact(gd.fs, { s: remaining, ts: config.fortuneSpins, aw: gd.aw }, where);
            assertExact(gd.orl, gd.rl, where);
            assertExact(gd.ge, [config.free, 11], where);
            assert.equal(gd.tb, 0, where);
            assert.equal(gd.blab, gd.blb, where);
            assert.equal(gd.bl, Math.round((gd.blb + gd.tw) * 100) / 100, where);
            if (index) {
              const prior = bd[index - 1].gd;
              assert.equal(gd.blb, prior.bl, where);
              assert.equal(gd.aw, Math.round((prior.aw + gd.tw) * 100) / 100, where);
            }
            const { gd: _gd, ...outer } = row;
            assertExact(outer, { tid: gd.sid, tba: 0, twla: gd.tw, bl: gd.bl, bt: row.bt }, where);
            assert.ok(!ids.has(row.tid), where);
            ids.add(row.tid);
            payout += Math.round(gd.tw * 100);
            spins++;
          }
          assertExact(summary, { tid: first.gd.psid, gid: config.id, cc: "PGC", ge: [config.free, 11],
            gtba: 0, gtwa: payout / 100, gtwla: payout / 100, mgcc: 0, fscc: 0 }, label);
          previous = undefined;
          countersKnown = false;
          continue;
        }
        const base = previous && Math.round(previous.bl * 100) === Math.round(first.gd.blb * 100)
          ? previous
          : new Logic().gameInfo(Math.round(first.gd.blb * 100));
        if (!previous || base !== previous) countersKnown = false;
        const logic = new LogicTest(group.bd.map(({ gd }) => gd));
        let state = base;
        let opening: SlotCommonResponse | undefined;
        let debitTotal = 0;
        let payoutTotal = 0;
        for (const row of group.bd) {
          const spinLabel = `${name} sid=${row.tid}`;
          assert.ok(!ids.has(row.tid), spinLabel);
          ids.add(row.tid);
          const accepted = logic.accept({ ...request, id: state.sid }, state);
          const debit = accepted.debit;
          const result = accepted.draw(row.tid, Math.round(state.bl * 100) - debit, lastRandom);
          const actual = logic.genRecord(result.state, row.bt);
          opening ??= result.state;
          if (countersKnown || !row.gd.tw) {
            assertExact(actual, row, spinLabel);
          } else {
            // 缺失前一局时只有首次未中奖之前的连赢基数不可知。
            assertSameFields(actual.gd, row.gd, `${spinLabel}.gd`);
            const { cwc, pcwc, ...actualGd } = actual.gd;
            const { cwc: wins, pcwc: paidWins, ...expectedGd } = row.gd;
            assert.ok(Number.isSafeInteger(wins) && wins >= cwc, spinLabel);
            assert.ok(Number.isSafeInteger(paidWins) && paidWins >= pcwc && paidWins <= wins, spinLabel);
            if (!debit) assert.equal(paidWins, 0, spinLabel);
            assertExact({ ...actual, gd: actualGd }, { ...row, gd: expectedGd }, spinLabel);
          }
          assert.equal(result.state.psid, group.tid, spinLabel);
          debitTotal += debit;
          payoutTotal += result.payout;
          state = result.state;
          spins++;
          if (state.st === config.base) paid++;
          if (!row.gd.tw) countersKnown = true;
        }
        assert.equal(ids.size - before, bd.length, label);
        assertExact({ tid: first.tid, gid: config.id, cc: "PGC", ge: logic.events(opening!),
          gtba: debitTotal / 100, gtwa: payoutTotal / 100, gtwla: (payoutTotal - debitTotal) / 100,
          mgcc: 0, fscc: 0 }, summary, label);
        if (!incompleteTail) {
          previous = state;
        } else {
          previous = undefined;
          countersKnown = false;
        }
      }
    }
  } finally {
    await store.close();
  }
  assert.equal(ids.size, spins, "sid 重复或漏计");
  console.log({ files: files.length, spins, paid, free: spins - paid, fragments });
}

/** 覆盖所有下注档位、五条线最高奖、非法档位和免费局锁档。 */
function checkRules() {
  const logic = new Logic();
  const initial = logic.gameInfo(10_000_000);
  assert.deepStrictEqual(initial.ci?.cs, [0.03, 0.1, 0.3, 0.9]);
  assert.deepStrictEqual(initial.ci?.ml, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const cs of config.coinCents.map((value) => value / 100)) {
    for (const ml of config.levels) {
      const accepted = logic.accept({ ...request, cs, ml }, initial);
      assert.equal(accepted.debit, Math.round(cs * 100) * ml * config.lines.length);
      const max = new LogicTest([{ ...historyDetail(SlotCommonResponse.create({ rl: Array(9).fill(0), cs, ml, mf: { mt: [2], ms: [true], mi: [0] }, gm: 2, it: false, hashr: "0:", st: 1, nst: 1, pf: 2, sid: "0", psid: "0" })) }]).accept({ ...request, cs, ml }, initial);
      const result = max.draw("max", 0, lastRandom);
      assert.equal(result.state.gwt, 4);
    }
  }
  for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }]) {
    assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
  }
  const triggered = new LogicTest([{ ...historyDetail(SlotCommonResponse.create({ rl: [2, 2, 2, 3, 3, 3, 4, 4, 4], cs: 0.3, ml: 2, mf: { mt: [2, 5, 5], ms: [true, true, true], mi: [0, 1, 2] }, gm: 12, it: false, hashr: "0:", st: 1, nst: 2, pf: 2, sid: "0", psid: "0" })) }]).accept(request, initial).draw("1", 0, lastRandom).state;
  assert.equal(triggered.nst, config.free);
  assert.throws(() => logic.accept(request, triggered), /STALE_SPIN/);
  assert.throws(() => logic.accept({ ...request, id: triggered.sid, ml: 1 }, triggered), /FREE_STAKE_LOCKED/);
}

checkRules();
await replay();
