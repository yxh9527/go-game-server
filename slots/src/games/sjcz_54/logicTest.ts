import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import { CaptainsBountyBetRequest, SlotCommonResponse } from "../../proto/54";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";
import { nextStage } from "./utils";

const request = CaptainsBountyBetRequest.create({
  id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2,
});
const noRandom = (): never => assert.fail("样本没有提供所需的盘面");
type Row = SlotRecord["bd"][number] & {
  gd: Pick<SlotCommonResponse, "rl" | "sid" | "psid" | "blb" | "aw" | "wm" | "hashr" | "fstc"> & {
    fs: { s: number; ts: number; as: number | null; aw: number } | null;
    rs: SlotCommonResponse["rs"] | null;
    rns: number[][] | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };

class LogicTest extends Logic {
  private readonly rl: number[];

  /** 回放只接收本把的 15 个盘面符号。 */
  constructor(rl: number[]) {
    super();
    this.rl = rl;
  }

  /** 连消时仅取每轴新落入的顶部格，其余格必须由上一把正式消除得到。 */
  protected override genSymbol(_st: number, col: number, count: number) {
    return this.rl.slice(col * 3, col * 3 + count);
  }

  /** 缺头时只求当前盘的结算增量；首盘没有消除前盘，从第二盘开始恢复掉落。 */
  fragment(psid: string, sid: string, balance: number, depth: number, index: number, prior?: SlotCommonResponse) {
    const st = depth ? config.freeCascade : config.free;
    const state = this.board(st, noRandom, depth ? prior : undefined);
    const delta = this.settleBoard(state, request, st, depth, index, sid, psid, balance);
    return { state, ...delta };
  }
}

/** 缺头组都保留到免费结束。独立计算四种可能的起始连消深度，不能从样本读取乘数或连赢次数。 */
function fragmentCandidates(group: Group) {
  return config.freeMultipliers.map((_, initialDepth) => {
    let depth = initialDepth;
    let balance = Math.round(group.bd[0].gd.blb * 100);
    let prior: SlotCommonResponse | undefined;
    const turns = group.bd.map(({ tid, gd }, i) => {
      const result = new LogicTest(gd.rl).fragment(group.tid, tid, balance, depth, i, prior);
      balance += result.payout;
      prior = result.state;
      depth = prior.cwc;
      return result;
    });
    // 从终点反向累加正式逻辑算出的次数变化，得到各把结束时尚未使用的免费次数。
    let remaining = 0;
    for (let i = turns.length - 1; i >= 0; i--) {
      const { state, payout, spinDelta } = turns[i];
      state.nst = nextStage(true, payout > 0, remaining > 0);
      remaining -= spinDelta;
    }
    return turns;
  });
}

/** 缺失前缀只影响绝对累计值、起始序号和首盘补位；这些字段逐把比较增量与内部关系。 */
function replayFragment(group: Group, name: string) {
  const logic = new Logic();
  const candidates = fragmentCandidates(group);
  // 所有候选都已经独立推到终点，以下只在断言阶段比较整段序列。
  const match = candidates.find((turns) => turns.every(({ state }, i) => state.wm === group.bd[i].gd.wm));
  const first = group.bd[0];
  assert.ok(match, `${name} sid=${first.tid} 免费乘数链不匹配`);
  assert.ok(group.bt < first.bt, `${name} sid=${first.tid}`);
  let credited = 0;
  let remaining = -match.reduce((sum, x) => sum + x.spinDelta, 0);
  for (const [i, { state, payout, awarded, spinDelta }] of match.entries()) {
    const row = group.bd[i];
    const label = `${name} sid=${row.tid}`;
    const prior = group.bd[i - 1]?.gd;
    const actual = logic.genRecord(state, row.bt);
    assertSameFields(actual.gd, row.gd, `${label}.gd`);
    const { aw, fstc, fs, rs, hashr, rns, ...detail } = row.gd;
    const { aw: _aw, fstc: _fstc, fs: _fs, rs: segment, hashr: hash, rns: refill, ...computed } = actual.gd;
    assertExact({ ...actual, gd: computed }, { ...row, gd: detail }, label);
    assert.ok(fs && fstc, label);
    remaining += spinDelta;
    assert.equal(fs.s, remaining, label);
    assert.equal(fs.as, awarded, label);
    assert.equal(fs.ts, fs.s + fstc[config.free], label);
    assert.equal(hashr, `${Object.values(fstc).reduce((n, v) => n + v, 0)}:${hash.split(":")[1]}`, label);
    assert.equal(rs?.bw, segment?.bw, label);
    if (state.st === config.free) assertExact(rs, segment, label);
    else if (prior) assert.equal(Math.round((rs!.aw - prior.rs!.aw) * 100), payout, label);
    if (prior) {
      assert.equal(Math.round((aw - prior.aw) * 100), payout, label);
      assert.equal(Math.round((fs.aw - prior.fs!.aw) * 100), payout, label);
      assert.equal(fs.ts - prior.fs!.ts, awarded, label);
      assertExact(fstc, {
        ...prior.fstc, [state.st]: (prior.fstc![state.st] ?? 0) + 1,
      }, label);
    }
    if (i || state.st === config.free) assertExact(refill, rns, label);
    else {
      assert.equal(rns?.length, 5, label);
      for (const [col, symbols] of rns!.entries()) {
        assert.ok(symbols.length <= 3, label);
        assertExact(symbols, state.rl.slice(3 * col, 3 * col + symbols.length), label);
      }
    }
    credited += payout;
  }
  return credited;
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((file) => /^54-.*\.json$/.test(file));
assert.ok(files.length);
const ids = new Set<string>();
let spins = 0, groups = 0, fragments = 0, fragmentRows = 0, missingTails = 0, gaps = 0;
const logic = new Logic();
const store = new MemoryStore();
for (const name of files) {
  const capture: { groups: Group[]; counts: { groups: number; bets: number }; verify: { missingOldSids: number } } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  const seen = new Set<string>();
  assert.equal(capture.groups.length, capture.counts.groups, name);
  let lastTime = 0;
  let balance = 10_000_000;
  for (const group of capture.groups.reverse()) {
    const first = group.bd[0];
    const label = `${name} sid=${first.tid}`;
    const fragment = first.tid !== group.tid;
    const prior = await store.locked(name, async (raw) =>
      raw ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64")) : undefined,
    );
    // 采集器标有缺失旧记录，且相邻付费组之间出现超过三分钟的空档。
    if (lastTime && group.bt - lastTime > 180_000 && capture.verify.missingOldSids > 0) {
      balance = Math.round(first.gd.blb * 100);
      gaps++;
    }
    let previous = prior ?? logic.gameInfo(balance);
    let debit = 0, credited = 0;
    let head: SlotCommonResponse | undefined;
    if (fragment) {
      fragments++;
      fragmentRows += group.bd.length;
      credited = replayFragment(group, name);
      balance = Math.round(first.gd.blb * 100) + credited;
    } else {
      for (const row of group.bd) {
        const message = `${name} sid=${row.tid}`;
        const game = new LogicTest(row.gd.rl);
        const accepted = game.accept({ ...request, id: previous.sid }, previous);
        const { state, payout } = accepted.draw(row.tid, balance - accepted.debit, noRandom);
        assertExact(game.genRecord(state, row.bt), row, message);
        head ??= state;
        previous = state;
        debit += accepted.debit;
        credited += payout;
        balance += payout - accepted.debit;
      }
      assert.equal(first.bt, group.bt, label);
      if (!logic.complete(previous)) missingTails++;
    }
    const checkpoint = !fragment && logic.complete(previous)
      ? Buffer.from(SlotCommonResponse.toBinary(previous)).toString("base64") : null;
    await store.locked(name, (_, save) => save(checkpoint));
    for (const row of group.bd) {
      const message = `${name} sid=${row.tid}`;
      assert.equal(row.gd.psid, group.tid, message);
      assert.equal(row.tid, row.gd.sid, message);
      assert.ok(row.bt >= lastTime, message);
      lastTime = row.bt;
      assert.ok(!seen.has(row.tid), message);
      seen.add(row.tid);
      ids.add(row.tid);
      spins++;
    }
    const { bd, bt, ...summary } = group;
    assertExact({
      tid: head?.sid ?? first.gd.psid, gid: config.id, cc: "PGC",
      gtba: debit / 100, gtwa: credited / 100, gtwla: (credited - debit) / 100,
      ge: head ? logic.events(head, bd.length) : [2, 11], mgcc: 0, fscc: 0,
    }, summary, label);
    groups++;
  }
  assert.equal(seen.size, capture.counts.bets, name);
}
await store.close();

// 固定输入的整局生成、所有档位、重复受理、档位锁和协议往返。
const initial = logic.gameInfo(10_000_000);
assert.equal(initial.ci?.mxl, 20);
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = logic.accept({ ...request, cs: c / 100, ml }, initial);
    assert.equal(accepted.debit, c * ml * 20);
    const draw = accepted.draw("1", 0, (n) => n - 1);
    assert.deepStrictEqual(accepted.draw("1", 0, (n) => n - 1), draw);
    assert.equal(draw.payout, 20 * 50 * c * ml);
    assert.equal(draw.state.gwt, 4);
    assert.equal(draw.state.nst, 4);
    assert.throws(() => logic.accept(request, draw.state), /STALE_SPIN/);
    assert.throws(() => logic.accept({ ...request, id: "1", cs: c === 3 ? 0.9 : 0.03 }, draw.state), /FREE_STAKE_LOCKED/);
  }
}
for (const invalid of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }]) {
  assert.throws(() => logic.accept({ ...request, ...invalid }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(logic, request, initial, 1199, 0, noRandom, noRandom), /INSUFFICIENT_BALANCE/);

const scatter = [1,2,3, 1,4,5, 1,6,7, 8,2,3, 4,5,6];
const trigger = new LogicTest(scatter).accept(request, initial).draw("1", 0, noRandom).state;
assert.equal(trigger.fs?.s, 10);
assert.throws(() => logic.accept({ ...request, id: "1", ml: 1 }, trigger), /FREE_STAKE_LOCKED/);
const retrigger = new LogicTest([1,2,3, 1,4,5, 1,6,7, 1,2,3, 1,5,6]);
const free = retrigger.accept({ ...request, id: "1" }, trigger);
assert.equal(free.debit, 0);
const extended = free.draw("2", 0, noRandom).state;
assert.deepStrictEqual(extended.fs, { s: 29, ts: 30, as: { Value: 20 }, aw: 0 });
assert.deepStrictEqual(logic.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(extended)), 1), logic.genRecord(extended, 1));

// 首轴夺宝不参与判线，百搭补齐第 1 线。三夺宝等消除后再触发，落入第四个多送五把。
const mixed = new LogicTest([1,6,4, 1,0,5, 1,6,7, 3,4,5, 4,5,6]);
const win = mixed.accept(request, initial).draw("1", 0, noRandom).state;
assert.deepStrictEqual(win.wp[1].Value, [1,4,7]);
assert.equal(win.fs, undefined);
assert.equal(win.nst, 4);
const refill = new LogicTest([1,1,4, 8,1,5, 7,1,7, 3,4,5, 4,5,6]);
const after = refill.accept({ ...request, id: "1" }, win).draw("2", Math.round(win.bl * 100), noRandom).state;
assert.equal(after.fs?.s, 15);
assert.equal(after.wm, 2);
assert.deepStrictEqual(logic.events(win, 1), [1, 11]);
assert.deepStrictEqual(logic.events(win, 2), [1, 2, 11]);

// 同一随机序列在不同档位按比例派彩，核对整局预占、累计、余额及免费结束条件。
let reference: number | undefined;
for (const [cs, ml] of [[0.03, 1], [0.3, 2], [0.9, 10]]) {
  let seed = 54001, sid = 0, stake = 0, winCents = 0;
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * limit);
  };
  let previous = initial;
  for (let i = 0; i < 1000; i++) {
    const input = { ...request, id: previous.sid, cs, ml };
    const balance = Math.round(previous.bl * 100);
    const plan = generateRound(logic, input, previous, balance, i, () => String(++sid), random);
    const total = plan.spins[0].payout + plan.reserve;
    previous = plan.spins.at(-1)!.state;
    assert.equal(previous.nst, 1);
    assert.equal(previous.aw, total / 100);
    assert.equal(previous.bl, (balance - plan.debit + total) / 100);
    assert.equal(previous.psid, plan.spins[0].state.sid);
    stake += plan.debit;
    winCents += total;
  }
  reference ??= winCents / stake;
  assert.equal(winCents / stake, reference);
  console.log({ cs, ml, paid: 1000, spins: sid, stake: stake / 100, payout: winCents / 100, rtp: reference });
}
console.log({ files: files.length, groups, spins, unique: ids.size, fragments, fragmentRows, missingTails, gaps });
