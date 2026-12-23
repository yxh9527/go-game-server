import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { generateRound } from "../../core/round";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic, type Board, type Request, type State } from "./logic";

class LogicTest extends Logic {
  board!: Board;

  /** 只注入三轴停位、翻倍轴停位和扑停方向，不读取样本的倍率或中奖结果。 */
  protected override genSymbol() {
    return this.board;
  }
}

const dir = new URL("../../../testData/", import.meta.url);
const game = new LogicTest();
const noRandom = () => assert.fail("回放不应重新抽取盘面");
const { ci, ...initial } = game.gameInfo(10_000_000);
assert.deepStrictEqual(initial, JSON.parse(readFileSync(new URL("init_24.json", dir), "utf8")));
assert.equal(ci?.bl, 100000);

type History = Omit<SlotRecord, "bd"> & {
  pid: number;
  bd: (SlotRecord["bd"][number] & { gd: State & { _VERS_: number } })[];
};
const samples: { name: string; group: History }[] = [];
const seen = new Set<string>();
for (const name of readdirSync(dir).filter(name => /^24-\d+\.json$/.test(name))) {
  const { counts, groups }: { counts: { groups: number; bets: number }; groups: History[] } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.deepStrictEqual(counts, { groups: groups.length, bets: groups.length }, name);
  for (const group of groups) {
    assert.ok(!seen.has(group.tid), `${name} 重复 sid=${group.tid}`);
    seen.add(group.tid);
    samples.push({ name, group });
  }
}
assert.ok(samples.length);
// 跨文件按投注时间衔接钱包，交易号并不单调。
samples.sort((a, b) => a.group.bt - b.group.bt);
let previous = game.gameInfo(Math.round(samples[0].group.bd[0].gd.blb * 100));
let debit = 0, credit = 0, wins = 0, pushes = 0, streakConflicts = 0;
let capturedStreak = 0;
const versions = new Map<number, number>();
for (const { name, group } of samples) {
  const label = `${name} sid=${group.tid}`;
  assert.equal(group.bd.length, 1, label);
  const [row] = group.bd;
  const { gd, bt, tid } = row;
  const { cs, ml, bn, frl, mp, pp } = gd;
  game.board = { frl, mp, pp };
  const accepted = game.accept({ id: previous.sid, cs, ml, bn }, previous);
  const { state, payout } = accepted.draw(tid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
  const record = game.genRecord(state, bt);
  // 原站的历史版本可随同一档位、同一盘面变化，独立核对，不作为本服的开奖输入。
  const { _VERS_: source, ...expected } = gd;
  const { _VERS_: local, ...actual } = record.gd;
  assert.ok(Number.isSafeInteger(source) && source > 0, label);
  versions.set(source, (versions.get(source) ?? 0) + 1);
  assert.equal(local, 1, label);
  assert.equal(expected.pcwc, expected.cwc, label);
  assert.equal(actual.cwc, payout ? previous.cwc + 1 : 0, label);
  assert.equal(actual.pcwc, actual.cwc, label);
  // 原历史有前把未中却标为连赢、连续命中却标为首赢的记录，单独计数，不能覆盖本服状态。
  if (expected.cwc !== (expected.tw ? capturedStreak + 1 : 0)) {
    assert.ok(expected.tw > 0 && Number.isSafeInteger(expected.cwc) && expected.cwc > 0, label);
    const { cwc: _c, pcwc: _p, ...computed } = actual;
    const { cwc: _ec, pcwc: _ep, ...captured } = expected;
    assert.deepStrictEqual({ ...record, gd: computed }, { ...row, gd: captured }, label);
    streakConflicts++;
  } else {
    assert.deepStrictEqual({ ...record, gd: actual }, { ...row, gd: expected }, label);
  }
  capturedStreak = expected.cwc;
  const { bd: _, cc, pid, ...summary } = group;
  assert.deepStrictEqual(summary, {
    gid: 24, tid, bt, ge: game.events(state), mgcc: 0, fscc: 0,
    gtba: accepted.debit / 100, gtwa: payout / 100, gtwla: (payout - accepted.debit) / 100,
  }, label);
  assert.equal(state.psid, group.tid, label);
  assert.equal(pid, 0, label);
  assert.ok(cc, label);
  previous = state;
  debit += accepted.debit;
  credit += payout;
  if (payout) wins++;
  if (state.pp) pushes++;
}
console.log({ samples: seen.size, wins, pushes, debit: debit / 100, credit: credit / 100,
  versions: Object.fromEntries(versions), streakConflicts });

/** 用指定中行和翻倍轴停位验证未被抓包覆盖的奖项。 */
function spin(rl: number[], bn: number, mp: number | null, prior: State = initial) {
  game.board = { frl: rl.flatMap(s => [7, s, 7]), mp, pp: null };
  const accepted = game.accept({ id: prior.sid, cs: 0.03, ml: 2, bn }, prior);
  return accepted.draw(String(Number(prior.sid) + 1), Math.round(prior.bl * 100) - accepted.debit, noRandom);
}
const payouts = [800, 400, 150, 80, 50, 30, 20];
for (const bn of [1, 2, 3]) {
  const mp = [null, 1, 4][bn - 1];
  for (const [symbol, base] of payouts.entries()) {
    const { state, payout } = spin([symbol, symbol, symbol], bn, mp);
    const odds = symbol === 0 && bn === 3 ? 2600 : base * bn;
    assert.equal(state.rwsp?.[1], odds);
    assert.equal(payout, 6 * odds * bn);
    assert.equal(state.lw?.[1], payout / 100);
  }
  assert.equal(spin([4, 6, 5], bn, mp).payout, 6 * 10 * bn * bn);
  for (const line of [[7, 7, 7], [0, 0, 7], [4, 5, 7], [4, 3, 5]]) {
    assert.equal(spin(line, bn, mp).payout, 0);
  }
}
for (const [mp, mv] of [1, 1, 2, 1, 3, 1, 2, 1, 2].entries()) {
  const { state } = spin([7, 7, 7], 3, mp);
  assert.equal(state.mv, mv);
  assert.equal(state.tw, 0);
}
const first = spin([0, 0, 0], 3, 4).state;
const second = spin([4, 6, 5], 1, null, first).state;
assert.equal(second.cwc, 2);
assert.equal(spin([0, 1, 2], 1, null, second).state.pcwc, 0);
assert.equal(game.gameInfo(123, second).bl, 1.23);
assert.equal(game.gameInfo(123, second).sid, second.sid);
const logic = new Logic();
const request: Request = { id: "0", cs: 0.5, ml: 1, bn: 2 };
for (const invalid of [{ cs: 0.001 }, { cs: 0.501 }, { ml: 0 }, { ml: 11 }, { ml: 1.1 },
  { bn: 0 }, { bn: 4 }, { bn: 1.5 }, { bn: NaN }]) {
  assert.throws(() => logic.accept({ ...request, ...invalid }, initial), /INVALID_STAKE/);
}
assert.throws(() => logic.accept(request, first), /STALE_SPIN/);
assert.throws(() => generateRound(logic, request, initial, 99, 0, noRandom, noRandom), /INSUFFICIENT_BALANCE/);
for (const cents of config.coinCents) for (const ml of config.levels) for (const bn of [1, 2, 3]) {
  const total = cents * ml * bn;
  const plan = generateRound(logic, { id: "0", cs: cents / 100, ml, bn }, initial, total, 0, () => "1", n => n - 1);
  assert.equal(plan.debit, total);
  assert.equal(plan.reserve, 0);
  assert.equal(plan.spins.length, 1);
  const { state, payout } = plan.spins[0];
  assert.equal(state.bl, payout / 100);
  assert.equal(state.tbb, cents * ml / 100);
  assert.deepStrictEqual(state.rl, [state.frl[1], state.frl[4], state.frl[7]]);
  assert.equal(state.mp, bn === 1 ? null : 8);
  assert.equal(state.mv, [null, 1, 2][bn - 1]);
}
