import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { generateRound } from "../../core/round";
import type { SlotRecord } from "../../rpc/types";
import { GaneshaFortuneBetRequest as Bet, SlotCommonResponse as Spin } from "../../proto/75";
import { config } from "./config";
import { Logic } from "./logic";
import { fall, hashResult, isCascade, type Board } from "./utils";

const request = Bet.create({ id: "0", cs: 0.3, ml: 2, pf: 2, btt: 2, wk: "0_C" });
const noRandom = (): never => assert.fail("回放不应请求额外随机数");
const logic = new Logic();
type Detail = SlotRecord["bd"][number] & {
  gd: Pick<Spin, "sid" | "psid" | "st" | "nst" | "aw" | "ssaw" | "cwc" | "hashr" | "orl" | "trl" | "blb" | "tw"> & {
    ebb: Spin["ebb"] | null;
    esb: Record<string, number[]> | null;
    fstc: Spin["fstc"] | null;
    fs: NonNullable<Spin["fs"]> | null;
    rs: (Omit<NonNullable<Spin["rs"]>, "rns"> & { rns: number[][] }) | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };

class LogicTest extends Logic {
  private readonly board: Pick<Board, "orl" | "trl" | "ebb">;

  /** 只保留未结算盘面，连块的边界和框色也是符号的一部分。 */
  constructor(board: Pick<Board, "orl" | "trl" | "ebb">) {
    super();
    this.board = board;
  }

  /** 连消只注入新格和银框换出的符号，旧格、框位置与变换记录由正式掉落逻辑重建。 */
  protected override genSymbol(previous?: Spin): Board {
    const { orl, trl, ebb } = this.board;
    if (previous && isCascade(previous.nst)) {
      return fall(previous, (col, index) => col === 6 ? trl[index] : orl[index]);
    }
    return { orl, trl, ebb };
  }

  /** 缺局首时只能确定首个可见阶段，使用正式单把判奖，保留未累计的变化量。 */
  fragment(prior: Spin | undefined, phase: number, sid: string, psid: string, balance: number) {
    const board = this.genSymbol(prior);
    const result = this.outcome(request, board, prior?.nst ?? phase, sid, psid, balance);
    result.state.hashr = hashResult(result.state, result.bet, result.payout);
    return result;
  }
}

/** 缺页首把没有旧盘，校验能与当前盘面独立对应的补入符号和变换终点。 */
function checkDrop(gd: Detail["gd"], label: string) {
  const { rs, orl, trl, ebb, esb } = gd;
  if (!isCascade(gd.st)) {
    assert.equal(rs, null, label);
    return;
  }
  assert.ok(rs, label);
  assertExact(Object.keys(rs).sort(), ["bweb", "espt", "esst", "rns", "trns"], `${label}.gd.rs`);
  assert.equal(rs.rns.length, 6, label);
  for (const [col, symbols] of rs.rns.entries()) {
    assert.deepStrictEqual(symbols, orl.slice(col * 5, col * 5 + symbols.length), label);
  }
  assert.deepStrictEqual(rs.trns, trl.slice(trl.length - rs.trns.length), label);
  for (const [id, change] of Object.entries(rs.espt)) {
    assertExact(Object.keys(change).sort(), ["np", "op"], `${label}.gd.rs.espt.${id}`);
    assert.deepStrictEqual(change.np, esb![id], label);
    assert.equal(change.np.length, change.op.length, label);
  }
  for (const [id, change] of Object.entries(rs.esst)) {
    assertExact(Object.keys(change).sort(), ["ns", "os"], `${label}.gd.rs.esst.${id}`);
    assert.equal(change.ns, orl[ebb![+id].fp], label);
    assert.equal(!!rs.bweb[+id], change.ns === config.wild, label);
  }
  for (const [id, block] of Object.entries(rs.bweb)) {
    assert.equal(rs.esst[+id]?.ns, config.wild, label);
    const old = rs.espt[+id]?.op ?? esb![id];
    assertExact({ fp: old[0], lp: old.at(-1), bt: 1, ls: 0 }, block, `${label}.gd.rs.bweb.${id}`);
  }
}

/** 无前序时排除绝对累计值和轮次前缀。后续逐把检验增量，不能把历史计数器传给开奖。 */
function compareFragment(actual: Detail, expected: Detail, prior: Detail | undefined, last: boolean, label: string) {
  assertSameFields(actual, expected, label);
  assertSameFields(actual.gd, expected.gd, `${label}.gd`);
  const { gd: a, ...row } = actual;
  const { gd: e, ...record } = expected;
  const { aw, ssaw, cwc, fstc, hashr, fs, rs, nst, ...fields } = e;
  const { aw: win, ssaw: cascadeWin, cwc: streak, fstc: _counts, hashr: hash, fs: free, rs: drop, nst: next, ...computed } = a;
  assertExact({ ...row, gd: computed }, { ...record, gd: fields }, label);
  assert.ok(Number.isFinite(aw) && Number.isFinite(ssaw) && Number.isSafeInteger(cwc), label);
  assert.ok(fstc && fstc[a.st] > 0, label);
  for (const [stage, count] of Object.entries(fstc)) {
    assert.ok([config.cascade, config.free, config.freeCascade].some(s => String(s) === stage), label);
    assert.ok(Number.isSafeInteger(count) && count > 0, label);
  }
  const turn = Object.values(fstc).reduce((n, v) => n + v, 0);
  assert.equal(hashr, `${turn}${hash.slice(hash.indexOf(":"))}`, label);
  const before = prior?.gd;
  if (before) {
    assert.deepStrictEqual(drop, rs, label);
    assert.equal(before.nst, e.st, label);
    assert.deepStrictEqual(fstc, { ...before.fstc, [a.st]: (before.fstc?.[a.st] ?? 0) + 1 }, label);
    assert.equal(Math.round((aw - before.aw) * 100), Math.round(win * 100), label);
  } else checkDrop(e, label);
  if (!isCascade(e.st)) {
    assert.equal(cascadeWin, ssaw, label);
    assert.equal(streak, cwc, label);
  } else if (before) {
    assert.equal(Math.round((ssaw - before.ssaw) * 100), Math.round(cascadeWin * 100), label);
    assert.equal(streak ? before.cwc + streak : 0, cwc, label);
  } else if (!streak) assert.equal(cwc, 0, label);
  if (!free || e.st === config.cascade) {
    assert.deepStrictEqual(free, fs, label);
    assert.equal(next, nst, label);
  } else {
    assert.ok(fs, label);
    assertSameFields(free, fs, `${label}.gd.fs`);
    assert.ok(Number.isFinite(fs.aw) && Number.isSafeInteger(fs.s) && Number.isSafeInteger(fs.ts), label);
    assert.deepStrictEqual([free.as, free.lwa], [fs.as, fs.lwa], label);
    assert.equal(fs.ts - fs.s, fstc[config.free], label);
    if (before?.fs) {
      assert.deepStrictEqual([free.s, free.ts, Math.round(free.aw * 100)],
        [fs.s - before.fs.s, fs.ts - before.fs.ts, Math.round((fs.aw - before.fs.aw) * 100)], label);
    }
    if (last) {
      assert.equal(fs.s, 0, label);
      assert.equal(nst, config.base, label);
      assert.equal(a.tw, 0, label);
    } else assert.equal(next, nst, label);
  }
}


const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^75-.*\.json$/.test(name));
assert.ok(files.length);
const store = new MemoryStore();
const ids = new Set<string>();
let rounds = 0, full = 0, fragments = 0, noHead = 0, noTail = 0, multiplied = 0;
for (const name of files) {
  const capture: { gid: string; groups: Group[]; counts: { groups: number; bets: number } } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(capture.gid, String(config.id), name);
  const start = ids.size;
  let lastTime = 0;
  for (const group of capture.groups.reverse()) {
    const { bd, bt: groupTime, ...summary } = group;
    const tid = group.tid;
    const fragment = bd[0].tid !== tid;
    if (fragment) noHead++;
    const context = `${name} sid=${bd[0].tid}`;
    let previous = await store.locked(name, async (raw) =>
      raw ? Spin.fromBinary(Buffer.from(raw, "base64")) : undefined);
    // 抓包翻页有整段空档。仅在缺页后用首个可见余额建立新的钱包基线。
    if (fragment || group.bt - lastTime > 100_000 || (previous && !logic.complete(previous))) previous = undefined;
    let balance = previous ? Math.round(previous.bl * 100) : lastTime ? Math.round(bd[0].gd.blb * 100) : 10_000_000;
    if (!fragment) previous ??= logic.gameInfo(balance);
    let first: Spin | undefined;
    let debit = 0, payout = 0;
    for (const [index, record] of bd.entries()) {
      const { gd, bt, tid: sid } = record;
      const label = `${name} sid=${sid}`;
      assert.equal(gd.psid, tid, label);
      assert.equal(gd.sid, sid, label);
      assert.ok(!ids.has(sid), label);
      ids.add(sid);
      const test = new LogicTest({ orl: gd.orl, trl: gd.trl, ebb: gd.ebb ?? {} });
      let state: Spin;
      if (fragment) {
        const result = test.fragment(previous, bd[0].gd.st, sid, tid, balance);
        state = result.state;
        payout += result.payout;
        compareFragment(test.genRecord(state, bt), record, bd[index - 1], index === bd.length - 1, label);
        fragments++;
      } else {
        const prior = previous!;
        if (index) assert.ok(!test.complete(prior), label);
        const accepted = test.accept({ ...request, id: prior.sid }, prior);
        debit += accepted.debit;
        const result = accepted.draw(sid, balance - accepted.debit, noRandom);
        payout += result.payout;
        state = result.state;
        assertExact(test.genRecord(state, bt), record, label);
        full++;
      }
      if (state.wml > config.multiplier) multiplied++;
      first ??= state;
      balance = Math.round(state.bl * 100);
      previous = state;
      lastTime = bt;
    }
    if (!fragment && !logic.complete(previous!)) noTail++;
    assertExact({
      tid: first!.psid, gid: config.id, cc: "PGC", ge: logic.events(first!, bd.length, previous), mgcc: 0, fscc: 0,
      gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100,
    }, summary, context);
    if (fragment) assert.ok(Number.isSafeInteger(groupTime) && groupTime < bd[0].bt, context);
    else assert.equal(groupTime, bd[0].bt, context);
    const checkpoint = fragment ? null : Buffer.from(Spin.toBinary(previous!)).toString("base64");
    await store.locked(name, (_, save) => save(checkpoint));
    rounds++;
  }
  assert.deepStrictEqual(capture.counts, { groups: capture.groups.length, bets: ids.size - start }, name);
}
await store.close();

const initial = logic.gameInfo(10_000_000);
assert.equal(initial.now, config.initial.now);
assert.equal(initial.tw, 0);
assert.equal(initial.ci?.mxl, 20);
const orl = [2,3,4,5,6, 7,7,7,7,7, 8,8,8,8,8, 9,9,9,9,9, 10,10,10,10,10, 11,11,11,11,11];
const scatter = new LogicTest({ orl, trl: [1,1,1,1], ebb: {} });
const trigger = scatter.accept(request, initial).draw("1", 0, noRandom).state;
assert.equal(trigger.fs?.s, 8);
assert.throws(() => logic.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => logic.accept({ ...request, id: "1", cs: 0.1 }, trigger), /FREE_STAKE_LOCKED/);
const retrigger = scatter.accept({ ...request, id: "1" }, trigger);
assert.equal(retrigger.debit, 0);
const extra = retrigger.draw("2", 0, noRandom).state;
assert.deepStrictEqual(extra.fs, { s: 15, ts: 16, as: 8, aw: 0, lwa: 0 });
assert.equal(extra.psid, "1");
assert.deepStrictEqual(retrigger.draw("2", 0, noRandom).state, extra);
const five = new LogicTest({ orl: [1, ...orl.slice(1)], trl: [1,1,1,1], ebb: {} });
assert.equal(five.accept(request, initial).draw("1", 0, noRandom).state.fs?.s, 10);
const hit = new LogicTest({ orl, trl: [0,2,10,11], ebb: {} });
const won = hit.accept(request, initial).draw("3", 0, noRandom).state;
assert.deepStrictEqual(logic.genRecord(Spin.fromBinary(Spin.toBinary(won)), 0), logic.genRecord(won, 0));
assert.equal(won.tw, 18);
assert.equal(won.nst, config.cascade);
assert.equal(won.now, 32400);
assert.throws(() => logic.accept({ ...request, id: "3", ml: 5 }, won), /FREE_STAKE_LOCKED/);
assert.throws(() => generateRound(logic, request, initial, 1199, 0, noRandom, noRandom), /INSUFFICIENT_BALANCE/);
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}

/** 每个档位使用相同的确定性序列，覆盖整局预生成和免费派彩预占。 */
function sample(cs: number, ml: number) {
  let seed = 75001, sid = 0, stake = 0, win = 0;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * n);
  };
  let prior = initial;
  for (let i = 0; i < 100; i++) {
    const plan = generateRound(logic, { ...request, id: prior.sid, cs, ml }, prior, 10_000_000, 0, () => String(++sid), random);
    assert.equal(plan.debit, Math.round(cs * 100) * ml * 20);
    const total = plan.spins.reduce((sum, spin) => sum + spin.payout, 0);
    assert.equal(plan.reserve, total - plan.spins[0].payout);
    prior = plan.spins.at(-1)!.state;
    assert.ok(logic.complete(prior));
    assert.equal(prior.aw, total / 100);
    assert.equal(prior.bl, (10_000_000 - plan.debit + total) / 100);
    stake += plan.debit;
    win += total;
  }
  return { spins: sid, rtp: win / stake };
}
const reference = sample(0.03, 1);
for (const cents of config.coinCents) {
  for (const ml of config.levels) assert.deepStrictEqual(sample(cents / 100, ml), reference);
}
assert.deepStrictEqual(logic.genRecord(Spin.fromBinary(Spin.toBinary(extra)), 0), logic.genRecord(extra, 0));
console.log({ files: files.length, rounds, spins: ids.size, full, fragments, noHead, noTail, multiplied, reference });
