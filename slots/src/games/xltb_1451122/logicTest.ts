import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import type { SlotRecord } from "../../rpc/types";
import type { RandomInt } from "../../core/baseLogic";
import { DragonFeature, SlotCommonResponse, type GeniesWishesBetRequest } from "../../proto/1451122";
import { config } from "./config";
import { Logic, type Draw } from "./logic";
import { evaluate } from "./utils";

const commonRequest = {
  atk: "",
  btt: 2,
  pf: 2,
  id: "0",
  wk: "0_C",
} as const;

type CaptureRow = SlotRecord["bd"][number] & {
  gd: Pick<SlotCommonResponse, "sid" | "psid" | "st" | "cs" | "ml" | "rl" | "orl" | "blb" | "ctw" | "aw" | "cwc" | "hashr"> & {
    cls: Record<string, number[]> | null;
    fstc: SlotCommonResponse["fstc"] | null;
    df: Pick<DragonFeature, "ss" | "bpc" | "ft"> & {
      idh: boolean[][];
      ffcs: number[] | null;
    } | null;
  };
};
type CaptureGroup = Omit<SlotRecord, "bd"> & { bd: CaptureRow[] };
type Capture = { gid: string; groups: CaptureGroup[]; counts: { groups: number; bets: number } };

/** 从样本只注入每把原盘及补入符号，判奖和状态推进均沿用正式逻辑。 */
class LogicTest extends Logic {
  private row?: CaptureRow;
  private readonly refillIndex = new Map<number, number>();

  /** 绑定当前样本行，清空本把补入游标。 */
  use(row: CaptureRow) {
    this.row = row;
    this.refillIndex.clear();
  }

  /** 使用本把历史中的实际盘面符号复现随机抽取，不读取中奖结果或状态字段。 */
  protected override genSymbol(kind: Draw, pos: number, random: RandomInt, exclude?: number): number {
    const row = this.row;
    assert.ok(row, "回放未绑定样本盘面");
    if (kind === "base") return row.gd.orl[pos];
    if (kind === "refill") {
      const col = Math.floor(pos / 5);
      const values = row.gd.cls?.[col] ?? [];
      const index = this.refillIndex.get(col) ?? 0;
      assert.ok(index < values.length, `样本缺少补入符号 col=${col} pos=${pos}`);
      this.refillIndex.set(col, index + 1);
      return values[index];
    }
    if (kind === "water") return row.gd.rl[pos];
    if (kind === "fire") {
      const col = Math.floor(pos / 5);
      const rowIndex = row.gd.rl.slice(col * 5, col * 5 + 5).indexOf(config.wild);
      assert.ok(rowIndex >= 0, `样本缺少火龙百搭 col=${col}`);
      return col * 5 + rowIndex;
    }
    assert.ok(row.gd.df?.ffcs, "巨龙模式缺少盘面特征记录");
    const symbols = row.gd.df.ffcs;
    assert.ok(pos < symbols.length, `样本缺少巨龙转换符号 ${pos}`);
    return symbols[pos];
  }

  /** 缺首页时从原盘及变换图案识别龙模式。仅累计可见段，不读取缺失阶段的奖额、收集数或轮次。 */
  fragment(request: GeniesWishesBetRequest, group: CaptureGroup, index: number, prior: SlotCommonResponse | undefined,
    balance: number, label: string) {
    const row = group.bd[index];
    const { gd } = row;
    const noRandom = (): never => assert.fail(`${label} 未记录的随机抽取`);
    const board = prior ? this.board(prior, noRandom) : { orl: gd.orl, cls: {} };
    const state = SlotCommonResponse.create({ ...board, rl: board.orl, swp: [...config.sticky], ge: [1, 11] });
    state.df = DragonFeature.create();
    const unit = Math.round(request.cs * 100) * request.ml;
    const giant = config.giantSticky.every(p => gd.rl[p] === config.wild);
    const ongoing = config.giantSticky.every(p => state.orl[p] === config.wild);
    const changed = state.orl.some((symbol, p) => gd.rl[p] !== symbol);
    const fire = state.orl.some((symbol, p) => gd.rl[p] === config.wild && symbol !== config.wild);
    if (giant || changed) {
      if (!ongoing) assert.equal(evaluate(SlotCommonResponse.create({ rl: state.orl }), unit), 0, label);
      this.transform(state, giant ? 4 : fire ? 3 : 2, !ongoing, noRandom);
    }
    const raw = evaluate(state, unit);
    // 无奖且原盘保持不变的续转是土龙移除，下一把仍走正式补位。
    if (!raw && !giant && !changed && index + 1 < group.bd.length) this.transform(state, 1, true, noRandom);
    const payout = this.settle(state, request, row.tid, group.tid, index + 1, prior?.cwc ?? 0,
      Math.round((prior?.aw ?? 0) * 100), balance, raw);
    const actual = this.genRecord(state, row.bt);
    assertSameFields(actual, row, label);
    assertSameFields(actual.gd, gd, `${label}.gd`);
    const { gd: detail, ...header } = actual;
    const { gd: _gd, ...expectedHeader } = row;
    assertExact(header, expectedHeader, label);
    const { cls, df, aw, cwc, fstc, hashr, ...rest } = gd;
    const { cls: fresh, df: feature, aw: _aw, cwc: _cwc, fstc: _fstc, hashr: hash, ...computed } = detail;
    assertExact(computed, rest, `${label}.gd`);
    const before = group.bd[index - 1]?.gd;
    if (prior) {
      assert.equal(prior.nst, config.cascade, label);
      assertExact(fresh, cls, `${label}.gd.cls`);
      assert.equal(aw, (Math.round(before.aw * 100) + payout) / 100, label);
      assert.equal(cwc, raw ? before.cwc + 1 : 0, label);
    } else {
      // 首次下落缺少消除格，仅能验证各列新图案位于跳过粘性格后的列首。
      assert.ok(cls && !Array.isArray(cls), label);
      const sticky = ongoing ? config.giantSticky : config.sticky;
      for (const [key, symbols] of Object.entries(cls)) {
        assert.match(key, /^[0-4]$/, label);
        const start = Number(key) * 5;
        const column = state.orl.slice(start, start + 5).filter((_, i) => !sticky.some(p => p === start + i));
        assert.ok(symbols.length > 0, label);
        assertExact(column.slice(0, symbols.length), symbols, `${label}.gd.cls.${key}`);
      }
      assert.ok(Number.isFinite(aw) && aw >= payout / 100, label);
      assert.ok(Number.isSafeInteger(cwc) && (raw ? cwc > 0 : cwc === 0), label);
    }
    assert.ok(fstc, label);
    const turn = fstc[config.cascade];
    assert.ok(Number.isSafeInteger(turn) && turn > 0, label);
    assertExact({ [config.cascade]: before ? before.fstc![config.cascade] + 1 : turn }, fstc, `${label}.gd.fstc`);
    assert.equal(hashr.slice(0, hashr.indexOf(":")), String(turn), label);
    assert.equal(hashr.slice(hashr.indexOf(":")), hash.slice(hash.indexOf(":")), label);
    assert.ok(df && feature, label);
    assertSameFields(feature, df, `${label}.gd.df`);
    const { ss, bpc, idh, ft, ...symbols } = df;
    const { ss: stage, bpc: _bpc, idh: _idh, ft: _ft, ...transformed } = feature;
    assertExact(transformed, symbols, `${label}.gd.df`);
    const triggered = state.ge[0] === 3;
    assert.ok(Number.isSafeInteger(ss) && ss >= 0 && ss <= config.charge.length, label);
    if (stage) assert.equal(ss, stage, label);
    if (before) assert.equal(ss, before.df!.ss + Number(triggered), label);
    assertExact(config.charge.map((_, i) => [i < ss, triggered && i + 1 === ss]), idh, `${label}.gd.df.idh`);
    const collected = bpc - state.wpl.length;
    assert.ok(Number.isSafeInteger(bpc) && collected >= 0, label);
    if (before) assert.equal(collected, before.df!.bpc, label);
    if (ss) assert.ok(collected >= config.charge[ss - 1], label);
    // 未孵化时，缺页前的排队快照只能校验形状；有前驱后可逐位验证保留与消耗。
    if (ss === 4) assertExact([false, false, false, raw > 0], ft, `${label}.gd.df.ft`);
    else if (triggered) assertExact(config.charge.map((threshold, i) =>
      (ss === 1 || i >= ss) && collected >= threshold), ft, `${label}.gd.df.ft`);
    else if (before) assertExact(before.df!.ft.map((queued, i) => i >= ss && queued), ft, `${label}.gd.df.ft`);
    else assert.ok(Array.isArray(ft) && ft.length === config.charge.length && ft.every(v => typeof v === "boolean"), label);
    assert.equal(raw / 100, gd.ctw, `${label} 可重建派奖`);
    return { state, payout };
  }
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^1451122-\d+\.json$/.test(name)).sort();
assert.ok(files.length > 0, "缺少 1451122 testData");
let groupsSeen = 0;
let spins = 0;
let fragments = 0;
const paidIds = new Set<string>();
for (const name of files) {
  const capture = JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Capture;
  assert.equal(capture.gid, String(config.id), name);
  const groups = [...capture.groups].sort((left, right) => left.bt - right.bt);
  let rowsSeen = 0;
  for (const group of groups) {
    assert.ok(group.bd.length > 0, `${name} 空局 ${group.tid}`);
    const { bd, bt, ...summary } = group;
    const first = bd[0];
    const context = `${name} sid=${first.tid}`;
    const fragment = first.tid !== group.tid;
    const bet = first.gd.cs;
    const level = first.gd.ml;
    const request: GeniesWishesBetRequest = { ...commonRequest, cs: bet, ml: level };
    const game = new LogicTest();
    let balance = Math.round(first.gd.blb * 100);
    let previous = game.gameInfo(balance);
    let head: SlotCommonResponse | undefined;
    let dragon = false;
    let debit = 0;
    let payout = 0;
    if (fragment) {
      assert.ok(Number.isSafeInteger(bt) && bt < first.bt, context);
      fragments++;
    } else {
      assert.equal(bt, first.bt, context);
      assert.equal(first.gd.st, config.base, `${context} 首把不是付费主旋转`);
      assert.ok(!paidIds.has(group.tid), `${context} duplicate paid group ${group.tid}`);
      paidIds.add(group.tid);
      previous.cs = bet;
      previous.ml = level;
    }
    for (const [index, row] of bd.entries()) {
      rowsSeen++;
      const label = `${name} group=${group.tid} sid=${row.tid}`;
      assert.equal(row.gd.sid, row.tid, label);
      assert.equal(row.gd.psid, group.tid, label);
      assert.equal(row.gd.cs, bet, `${label} bet size`);
      assert.equal(row.gd.ml, level, `${label} bet level`);
      game.use(row);
      if (fragment) {
        const result = game.fragment(request, group, index, index ? previous : undefined, balance, label);
        previous = result.state;
        payout += result.payout;
        if (previous.ge[0] === 3) dragon = true;
      } else {
        const accepted = game.accept({ ...request, id: previous.sid }, previous);
        assert.equal(row.gd.st, previous.nst, `${label} state predecessor`);
        assert.equal(accepted.debit / 100, row.tba, `${label} wager`);
        const result = accepted.draw(row.tid, balance - accepted.debit, () => {
          throw new Error(`${label}: replay requested an unrecorded random value`);
        });
        assertExact(game.genRecord(result.state, row.bt), row, label);
        debit += accepted.debit;
        payout += result.payout;
        previous = result.state;
      }
      head ??= previous;
      balance = Math.round(previous.bl * 100);
      spins++;
    }
    assert.equal(previous.psid, group.tid, `${context} state chain`);
    const ge = fragment ? (dragon ? [1, 3, 11] : [1, 11]) : game.events(head!, bd.length);
    assertExact({
      tid: head!.psid, gid: config.id, cc: "PGC", ge, mgcc: 0, fscc: 0,
      gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100,
    }, summary, context);
    groupsSeen++;
  }
  assert.equal(rowsSeen, capture.counts.bets, `${name} row count`);
  assert.equal(capture.groups.length, capture.counts.groups, `${name} group count`);
}

const logic = new Logic();
const initial = logic.gameInfo(10_000_000);
for (const coinCents of config.coinCents) {
  for (const level of config.levels) {
    const request: GeniesWishesBetRequest = { ...commonRequest, cs: coinCents / 100, ml: level };
    assert.equal(logic.accept(request, initial).debit, coinCents * level * config.baseBet);
  }
}
for (const change of [
  { cs: 0 },
  { cs: Number.NaN },
  { cs: 0.30001 },
  { ml: 0 },
  { ml: config.levels.at(-1)! + 1 },
  { ml: 1.5 },
]) {
  assert.throws(() => logic.accept({ ...commonRequest, cs: 0.3, ml: 2, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => logic.accept({ ...commonRequest, id: "stale", cs: 0.3, ml: 2 }, initial), /STALE_SPIN/);
console.log({ files: files.length, groups: groupsSeen, spins, fragments, paidGroups: paidIds.size });
