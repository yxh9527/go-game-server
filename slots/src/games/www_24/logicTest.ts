import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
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
assertExact(initial, JSON.parse(readFileSync(new URL("init_24.json", dir), "utf8")), "init_24.json sid=0 GameInfo");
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
  assertExact(counts, { groups: groups.length, bets: groups.length }, name);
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
let debit = 0, credit = 0, wins = 0, pushes = 0;
const differences: string[] = [];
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
  assertSameFields(record.gd, gd, `${label}.gd`);
  assertExact(state, actual, `${label} Spin`);
  assert.ok(Number.isSafeInteger(source) && source > 0, label);
  versions.set(source, (versions.get(source) ?? 0) + 1);
  assert.equal(local, 1, label);
  // BetHistory 不带下注请求的 id。按时间构造前驱时同时检查钱包衔接，不能拿期望计数修正下一把。
  assert.equal(previous.bl, gd.blb, `${label} 前驱余额`);
  try {
    assertExact({ ...record, gd: actual }, { ...row, gd: expected }, label);
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
    differences.push(`${error.message.split("\n")[0]} 前驱=${previous.sid} 前奖=${previous.tw} ` +
      `本奖=${state.tw} cwc/pcwc 本地=${state.cwc}/${state.pcwc} 样本=${gd.cwc}/${gd.pcwc} 版本=${source}`);
  }
  const { bd: _, cc, pid, ...summary } = group;
  assertExact(summary, {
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
  versions: Object.fromEntries(versions), mismatches: differences.length });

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
// 同档连续命中也分别开局，不能把上一个 psid 的计数累加到下一局。
const first = spin([6, 5, 5], 1, null).state;
const second = spin([6, 6, 6], 1, null, first).state;
assert.notEqual(second.psid, first.psid);
assert.deepStrictEqual([first.cwc, first.pcwc, second.cwc, second.pcwc], [1, 1, 1, 1]);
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

if (differences.length) assert.fail(`旺旺旺 ${differences.length} 条回放与样本不符：\n${differences.join("\n")}`);
