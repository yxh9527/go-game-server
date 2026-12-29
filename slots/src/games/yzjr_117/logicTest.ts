import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { generateRound } from "../../core/round";
import { CocktailNiteBetRequest, SlotCommonResponse } from "../../proto/117";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";
import { feature, hashResult } from "./utils";

interface CapturedBlock {
  fp: number;
  lp: number;
  bt: number;
  ls: number;
}

interface CapturedFree {
  aw: number;
  s: number;
  ts: number;
  as: number;
}

interface CapturedRespin {
  rnm: number[] | null;
  nes: Record<string, number[]> | null;
  neb: Record<string, CapturedBlock> | null;
}

interface CapturedData {
  orl: number[];
  ebb: Record<string, CapturedBlock>;
  esb: Record<string, number[]>;
  es: Record<string, number[]>;
  estbr: Record<string, number[]> | null;
  wp: Record<string, number[]> | null;
  bwp: Record<string, number[][]> | null;
  lw: Record<string, number> | null;
  snww: Record<string, number> | null;
  rwsp: Record<string, number> | null;
  ptbr: number[] | null;
  mwp: number[] | null;
  fstc: Record<string, number> | null;
  fs: CapturedFree | null;
  rs: CapturedRespin | null;
  morl: number[];
  mrl: number[];
  ge: number[];
  st: number;
  nst: number;
  gm: number;
  ft: number;
  sc: number;
  gwt: number;
  tw: number;
  ctw: number;
  np: number;
  bl: number;
  blb: number;
  blab: number;
  aw: number;
  ssaw: number;
  hashr: string;
  sid: string;
  psid: string;
  tb: number;
}

type Detail = {
  tid: string;
  tba: number;
  twla: number;
  bl: number;
  bt: number;
  gd: CapturedData;
};
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };
const request = CocktailNiteBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, btt: 2, wk: "0_C" });
const noRandom = (): never => assert.fail("回放出现未记录的随机请求");

class LogicTest extends Logic {
  /** 只接收变身前符号及其占格和背景，丢弃样本块编号。 */
  private readonly board: CapturedData;

  constructor(board: CapturedData) {
    super();
    this.board = board;
  }

  /** 仅提供空位中的新符号；所有保留位置、合并块位移和百搭均由正式逻辑生成。 */
  protected override genSymbol(_st: number, col: number, count: number, height: number) {
    const start = col * 5;
    const symbols = this.board.orl.slice(start, start + count);
    if (!height) return { symbols };
    const block = Object.values(this.board.ebb).find(b => b.fp >= start && b.lp < start + count);
    assert.ok(block);
    const { fp, lp, bt } = block;
    assert.ok(height < 0 || lp - fp + 1 === height);
    assert.ok(symbols.slice(fp - start, lp - start + 1).every(x => x === symbols[fp - start]));
    return { symbols, block: { fp, lp, bt, ls: 1 } };
  }

  /** 缺失触发段的六局均从一次新免费转开始，先由正式判奖重建不依赖前缀的数据。 */
  fragment(previous?: SlotCommonResponse) {
    const prior = previous?.twbm ? previous : undefined;
    return this.outcome(request, prior ? config.freeCascade : config.free, prior, noRandom);
  }

  /** 暴露正式逻辑的中奖等级计算给缺首局的独立断言。 */
  tier(payout: number, bet: number) {
    return this.winTier(payout, bet);
  }
}

/** 分离缺首时依赖未知倍数轴、累计值或轮次的字段，其余逐项严格比较。 */
function independent(value: unknown) {
  const gd = value as CapturedData;
  const {
    morl, mrl, gm, ft, fs, nst, ge, fstc, hashr, gwt, tw, ctw, np, bl, blb, blab, aw, ssaw,
    rs, ...board
  } = gd;
  if (!rs) return { ...board, rs };
  const { rnm, ...changes } = rs;
  return { ...board, rs: changes };
}

/** 缺首局不构造虚假前驱。以实际钱包差额核对金额，检查跨把增量、轴变化和累计值的连续性。 */
function replayTail(group: Group, name: string) {
  let previous: SlotCommonResponse | undefined;
  let last: Detail["gd"] | undefined;
  let paid = 0, subtotal = 0;
  for (const row of group.bd) {
    const { gd, tid, bt, bl, tba, twla } = row;
    const label = `${name} sid=${tid}`;
    const logic = new LogicTest(gd);
    const { state, total, award, bet } = logic.fragment(previous);
    state.sid = tid;
    state.psid = group.tid;
    const record = logic.genRecord(state, bt);
    assertSameFields(record, row, label);
    assertSameFields(record.gd, gd, `${label}.gd`);
    const { gd: actual, bl: _balance, twla: _net, ...header } = record;
    const { gd: _gd, bl: _bl, twla: _twla, ...expectedHeader } = row;
    assertExact(header, expectedHeader, label);
    if (actual.rs) assertSameFields(actual.rs, gd.rs, `${label}.gd.rs`);
    assertExact(independent(actual), independent(gd), `${label}.gd`);
    assert.ok(gd.fs && gd.fstc && gd.fstc[gd.st] > 0, label);
    assertExact(Object.keys(gd.fs).sort(), ["as", "aw", "s", "ts"], `${label}.gd.fs`);
    if (!last) for (const [stage, count] of Object.entries(gd.fstc)) {
      assert.ok([config.cascade, config.free, config.freeCascade].some(s => String(s) === stage), label);
      assert.ok(Number.isSafeInteger(count) && count > 0, label);
    }
    assert.ok(Number.isFinite(gd.aw) && Number.isFinite(gd.blb) && Number.isFinite(gd.fs.aw), label);
    assert.ok(Number.isSafeInteger(gd.fs.s) && Number.isSafeInteger(gd.fs.ts), label);
    assert.equal(gd.fs.as, award, label);
    const win = Math.round(bl * 100) - Math.round(gd.blb * 100);
    assert.equal(bl, (Math.round(gd.blb * 100) + win) / 100, label);
    assert.equal(win, total * gd.gm, label);
    assert.equal(gd.gm, state.mwp.length ? state.mwp.reduce((n, i) => n + gd.mrl[i], 0) : Number(total > 0), label);
    assert.deepStrictEqual([tba, gd.blab, gd.bl, twla, gd.tw, gd.ctw, gd.np],
      [0, gd.blb, bl, win / 100, win / 100, win / 100, win / 100], label);
    subtotal = (state.rs ? subtotal : 0) + win;
    assert.equal(gd.ssaw, subtotal / 100, label);
    assert.equal(gd.fs.ts - gd.fs.s, gd.fstc[config.free], label);
    assert.equal(gd.nst, state.twbm ? config.freeCascade : gd.fs.s ? config.free : config.base, label);
    assert.deepStrictEqual(gd.ge, [gd.nst === config.free ? 2 : 1, 11], label);
    assert.equal(gd.gwt, logic.tier(win, bet), label);
    assert.equal(gd.ft, feature(gd), label);
    assert.equal(gd.hashr.split(":")[0], String(Object.values(gd.fstc).reduce((a, b) => a + b, 0)), label);
    assert.ok([...gd.hashr.matchAll(/#MT#(\d+)#/g)].every(m => Number(m[1]) === gd.gm), label);
    assert.equal(gd.hashr.slice(gd.hashr.indexOf(":" )).replace(/#MT#\d+#/g, "#MT#0#"),
      hashResult(state, bet, win).slice(1), label);
    if (last) {
      assert.equal(gd.blb, last.bl, label);
      assert.equal(gd.st, last.nst, label);
      assert.deepStrictEqual(gd.morl, last.mrl, label);
      assert.equal(Math.round(gd.aw * 100) - Math.round(last.aw * 100), win, label);
      assert.equal(Math.round(gd.fs.aw * 100) - Math.round(last.fs!.aw * 100), win, label);
      assert.equal(gd.fs.ts, last.fs!.ts + award, label);
      assert.deepStrictEqual(gd.fstc, { ...last.fstc, [gd.st]: (last.fstc![gd.st] ?? 0) + 1 }, label);
    }
    if (gd.rs && !previous?.mwp.length) assert.equal(gd.rs.rnm, null, label);
    assert.equal(gd.morl.length, config.initialMultipliers.length, label);
    assert.ok(gd.morl.every(m => Number.isSafeInteger(m) && m > 0), label);
    const incoming = gd.rs?.rnm ?? [];
    assert.equal(incoming.length, previous?.mwp.length ?? 0, label);
    assert.deepStrictEqual(gd.mrl, [...gd.morl.filter((_, i) => !previous?.mwp.includes(i)), ...incoming], label);
    for (const [i, m] of incoming.entries()) assert.equal(m, gd.morl[3] + (i + 1) * config.multiplierStep, label);
    previous = state;
    last = gd;
    paid += win;
  }
  assert.equal(last?.nst, config.base, `${name} sid=${group.bd.at(-1)!.tid}`);
  return paid;
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter(name => /^117-.*\.json$/.test(name)).sort();
assert.ok(files.length);
const ids = new Set<string>();
const logic = new Logic();
let groups = 0, missingHead = 0, missingEnd = 0, fragments = 0, full = 0, free = 0, cascades = 0;
for (const name of files) {
  const capture: { gid: string; groups: Group[]; counts: { groups: number; bets: number } } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(capture.gid, String(config.id), name);
  assert.equal(capture.groups.length, capture.counts.groups, name);
  let previous: SlotCommonResponse | undefined = logic.gameInfo(10_000_000);
  const start = ids.size;
  for (const group of capture.groups.reverse()) {
    const { bd, bt, ...summary } = group;
    const tid = group.tid;
    const label = `${name} sid=${bd[0].tid}`;
    const tail = bd[0].tid !== tid;
    let debit = 0, payout = 0;
    let first: SlotCommonResponse | undefined;
    for (const record of bd) {
      const at = `${name} sid=${record.tid}`;
      assert.equal(record.gd.psid, tid, at);
      assert.equal(record.gd.sid, record.tid, at);
      assert.ok(!ids.has(record.tid), at);
      ids.add(record.tid);
      if (tail) continue;
      const game = new LogicTest(record.gd);
      previous ??= game.gameInfo(Math.round(record.gd.blb * 100));
      const accepted = game.accept({ ...request, id: previous.sid }, previous);
      const draw = accepted.draw(record.tid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
      const state = draw.state;
      first ??= state;
      assertExact(game.genRecord(state, record.bt), record, at);
      if (state.rs) cascades++;
      if (state.st === config.free) free++;
      full++;
      debit += accepted.debit;
      payout += draw.payout;
      previous = state;
    }
    if (tail) {
      assert.ok(Number.isSafeInteger(bt) && bt < bd[0].bt, label);
      payout = replayTail(group, name);
      missingHead++;
      fragments += bd.length;
      previous = undefined;
    } else if (!logic.complete(previous!)) {
      missingEnd++;
      previous = undefined;
    }
    if (!tail) assert.equal(bt, bd[0].bt, label);
    assertExact({
      tid: first?.psid ?? bd[0].gd.psid, gid: config.id, cc: "PGC",
      gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100,
      ge: tail ? [1, 2, 11] : logic.events(first!, bd.length), mgcc: 0, fscc: 0,
    }, summary, label);
    groups++;
  }
  assert.equal(ids.size - start, capture.counts.bets, name);
}

const initial = logic.gameInfo(10_000_000);
assert.equal(initial.ci?.mxl, 20);
assert.equal(initial.twbm, 0);
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const spin = logic.accept({ ...request, cs: c / 100, ml }, initial);
    assert.equal(spin.debit, c * ml * 20);
    const draw = spin.draw("1", 0, n => n - 1);
    assert.equal(draw.state.now, 400);
    assert.equal(draw.state.snww[12], 400);
    assert.equal(draw.payout, 400 * 4 * c * ml);
    assert.equal(draw.state.gwt, 4);
    assert.throws(() => logic.accept(request, draw.state), /STALE_SPIN/);
    assert.throws(() => logic.accept({ ...request, id: "1", ml: ml === 1 ? 2 : 1 }, draw.state), /FREE_STAKE_LOCKED/);
  }
}
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(logic, request, initial, 1199, 0, noRandom, noRandom), /INSUFFICIENT_BALANCE/);

// 固定种子同时覆盖正式符号生成、全局预生成、档位等比派彩与 protobuf 往返。
let reference: number | undefined;
for (const [cs, ml] of [[0.03, 1], [0.3, 2], [0.9, 10]]) {
  let seed = 117001, sid = 0, cost = 0, won = 0;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * n);
  };
  let state = initial;
  for (let i = 0; i < 1000; i++) {
    const plan = generateRound(logic, { ...request, cs, ml, id: state.sid }, state, 10_000_000, i, () => String(++sid), random);
    const last = plan.spins.at(-1)!.state;
    assert.ok(logic.complete(last));
    assert.equal(plan.reserve + plan.spins[0].payout, Math.round(last.aw * 100));
    assert.equal(last.psid, plan.spins[0].state.sid);
    assert.equal(last.bl, (10_000_000 - plan.debit + Math.round(last.aw * 100)) / 100);
    for (const turn of plan.spins) {
      const response = SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(turn.state));
      assert.deepStrictEqual(logic.genRecord(response, i), logic.genRecord(turn.state, i));
    }
    state = last;
    cost += plan.debit;
    won += plan.reserve + plan.spins[0].payout;
  }
  reference ??= won / cost;
  assert.equal(won / cost, reference);
  console.log({ cs, ml, rounds: 1000, spins: sid, stake: cost / 100, payout: won / 100, rtp: reference, target: "未提供" });
}
console.log({ files: files.length, groups, spins: ids.size, full, fragments, missingHead, missingEnd, free, cascades });
