import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import type { SlotRecord } from "../../rpc/types";
import type { RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type GeniesWishesBetRequest } from "../../proto/1451122";
import { config } from "./config";
import { Logic, type Draw } from "./logic";
import { evaluate, historyDetail } from "./utils";

const commonRequest = {
  atk: "",
  btt: 2,
  pf: 2,
  id: "0",
  wk: "0_C",
} as const;

type CaptureDetail = Omit<SlotCommonResponse, "cls"> & {
  orl: number[];
  rl: number[];
  cls: Record<string, number[]> | null;
};
type CaptureRow = SlotRecord["bd"][number] & { gd: CaptureDetail };
type CaptureGroup = {
  tid: string;
  gid: number;
  cc: string;
  gtba: number;
  gtwa: number;
  gtwla: number;
  bt: number;
  ge: number[];
  bd: CaptureRow[];
};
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
    assert.ok(row.gd.df, "巨龙模式缺少盘面特征记录");
    const symbols = row.gd.df.ffcs;
    assert.ok(pos < symbols.length, `样本缺少巨龙转换符号 ${pos}`);
    return symbols[pos];
  }
}

/** 对缺少付费局前缀的局段，只核验由留存盘面独立重建的判奖字段。 */
function replayFragment(row: CaptureRow, betUnit: number, label: string) {
  const state = SlotCommonResponse.create({ rl: [...row.gd.rl], wp: {}, cp: {}, wpl: [], rwsp: "" });
  const payout = evaluate(state, betUnit);
  const detail = historyDetail(state);
  for (const key of ["wp", "cp", "wpl", "rwsp"] as const) {
    assert.deepStrictEqual(detail[key], row.gd[key], `${label} 可重建字段 ${key}`);
  }
  assert.equal(payout / 100, row.gd.ctw, `${label} 可重建派奖`);
  assert.equal(row.tba, 0, `${label} 缺失前缀为续转`);
  assert.equal(row.twla, row.gd.ctw, `${label} 续转净额`);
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
    const first = group.bd[0];
    const fragment = first.tid !== group.tid;
    const bet = first.gd.cs;
    const level = first.gd.ml;
    const request: GeniesWishesBetRequest = { ...commonRequest, cs: bet, ml: level };
    let previous = new Logic().gameInfo(Math.round(first.gd.blb * 100));
    let debit = 0;
    let payout = 0;
    if (!fragment) {
      assert.equal(first.gd.st, config.base, `${name} 首把不是付费主旋转 ${group.tid}`);
      assert.ok(!paidIds.has(group.tid), `${name} duplicate paid group ${group.tid}`);
      paidIds.add(group.tid);
      previous.cs = bet;
      previous.ml = level;
    }
    for (const row of group.bd) {
      rowsSeen++;
      const label = `${name} group=${group.tid} sid=${row.tid}`;
      assert.equal(row.gd.sid, row.tid, label);
      assert.equal(row.gd.psid, group.tid, label);
      assert.equal(row.gd.cs, bet, `${label} bet size`);
      assert.equal(row.gd.ml, level, `${label} bet level`);
      if (fragment) {
        replayFragment(row, Math.round(bet * 100) * level, label);
        spins++;
        continue;
      }
      const game = new LogicTest();
      game.use(row);
      const accepted = game.accept({ ...request, id: previous!.sid }, previous!);
      assert.equal(row.gd.st, previous!.nst, `${label} state predecessor`);
      assert.equal(accepted.debit / 100, row.tba, `${label} wager`);
      const result = accepted.draw(row.tid, Math.round(previous!.bl * 100) - accepted.debit, () => {
        throw new Error(`${label}: replay requested an unrecorded random value`);
      });
      const record = game.genRecord(result.state, row.bt);
      assert.deepStrictEqual(record, row, label);
      debit += accepted.debit;
      payout += result.payout;
      previous = result.state;
      spins++;
    }
    if (fragment) {
      fragments++;
      continue;
    }
    assert.equal(debit / 100, group.gtba, `${name} group=${group.tid} total bet`);
    assert.equal(payout / 100, group.gtwa, `${name} group=${group.tid} total win`);
    assert.equal((payout - debit) / 100, group.gtwla, `${name} group=${group.tid} net result`);
    assert.equal(previous!.psid, group.tid, `${name} group=${group.tid} state chain`);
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
