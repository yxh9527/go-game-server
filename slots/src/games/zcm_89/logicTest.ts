import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import type { SlotRecord } from "../../rpc/types";
import { LuckyNekoBetRequest, SlotCommonResponse as Spin } from "../../proto/89";
import { config } from "./config";
import { Logic } from "./logic";
import { drop, hashResult, multiplier, nextStage, winType, type Board } from "./utils";

// 抓包只声明回放需访问的生成类型字段；其余 JSON 原样参与整条深比较。
type Detail = SlotRecord["bd"][number] & {
  gd: Pick<Spin, "sid" | "psid" | "st" | "nst" | "rl" | "trl" | "bl" | "blb" | "blab" | "tw" | "np" |
    "ctw" | "ssaw" | "aw" | "lcc" | "lcm" | "gwt" | "hashr" | "cwc"> & {
    ebb: Spin["ebb"] | null;
    esb: Record<string, number[]> | null;
    fstc: Spin["fstc"] | null;
    fs: NonNullable<Spin["fs"]> | null;
    rs: (Omit<NonNullable<Spin["rs"]>, "rns"> & { rns: number[][] }) | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };
const request = LuckyNekoBetRequest.create({ id: "0", cs: 0.3, ml: 2, btt: 2, pf: 2, wk: "0_C" });
const noRandom = (): never => assert.fail("历史盘面之外的抽样");

class LogicTest extends Logic {
  private readonly board: Board;

  /** 只注入主轴、顶轴和不可由相邻同符号区分的合并块、边框。 */
  constructor(board: Board) {
    super();
    this.board = board;
  }

  /** 连消只给新落下和银框变出的符号，移动、保留、转百搭全部由正式算法完成。 */
  protected override genSymbol(previous?: Spin): Board {
    if (!previous || previous.nst === config.base || previous.nst === config.free) return this.board;
    return drop(previous, (col, pos) => col === 6 ? this.board.trl[pos] : this.board.rl[pos]);
  }

  /** 缺开局时照常判路和生成下次落盘所需的块，不构造不存在的上一把。 */
  fragment(st: number, sid: string, psid: string, previous?: Spin) {
    return this.outcome(request, st, sid, psid, this.genSymbol(st === config.free ? undefined : previous));
  }
}

/** 缺头首把没有原位置和旧符号可供对拍；核对可见的新符号与变换目标，只向盘面提供新符号。 */
function checkFirstDrop(gd: Detail["gd"], label: string): Board["rs"] {
  const { rs, rl, trl } = gd;
  if (!rs) return undefined;
  assertExact(rs.bweb, {}, label);
  assert.equal(rs.rns.length, 6, label);
  const rns = rs.rns.map((symbols, col) => {
    const Value = rl.slice(col * 5, col * 5 + symbols.length);
    assertExact(Value, symbols, label);
    return { Value };
  });
  const trns = trl.slice(trl.length - rs.trns.length);
  assertExact(trns, rs.trns, label);
  for (const [id, move] of Object.entries(rs.espt)) {
    assertExact(move.np, gd.esb![id], label);
    const shift = move.np[0] - move.op[0];
    assert.ok(shift > 0 && shift <= rns[Math.floor(move.np[0] / 5)].Value.length, label);
    assertExact(move.op.map((p) => p + shift), move.np, label);
  }
  for (const [id, change] of Object.entries(rs.esst)) {
    assert.equal(change.ns, rl[gd.ebb![+id].fp], label);
    assert.ok(change.os >= config.cat && change.os <= 12, label);
  }
  return { rns, trns, esst: rs.esst, espt: {}, bweb: {} };
}

/** 分离依赖缺失前缀的字段，下方逐项检查差值或跨字段恒等式。 */
function independent({ gd, tid, bt, tba }: Detail, firstDrop: boolean) {
  const {
    rs, fs, bl, blb, blab, tw, np, ctw, ssaw, aw, lcc, lcm, gwt, hashr, cwc, fstc, nst, ...fields
  } = gd;
  return firstDrop ? { tid, bt, tba, ...fields } : { tid, bt, tba, ...fields, rs };
}

/** 仅断言残页中可观测的增量和一致性；样本计数、派彩、倍率均不写入判奖状态。 */
function checkFragment(group: Group, name: string, opening: number) {
  let previous: Spin | undefined;
  let last: Detail["gd"] | undefined;
  let credited = 0;
  const states: Spin[] = [];
  for (const record of group.bd) {
    const { gd, tid, bt } = record;
    const label = `${name} sid=${tid}`;
    const st = last?.nst ?? gd.st;
    const free = st === config.free || st === config.freeCascade;
    const firstDrop = !last && st !== config.free;
    const board: Board = { rl: gd.rl, trl: gd.trl, ebb: gd.ebb ?? {} };
    if (firstDrop) {
      assert.ok(gd.rs, label);
      board.rs = checkFirstDrop(gd, label);
    }
    const logic = new LogicTest(board);
    const { state, raw, bet, extra, cats } = logic.fragment(st, tid, group.tid, previous);
    const result = logic.genRecord(state, bt);
    assertSameFields(result, record, label);
    assertSameFields(result.gd, gd, `${label}.gd`);
    assertExact(independent(result, firstDrop), independent(record, firstDrop), label);
    const balance = Math.round(gd.bl * 100);
    const win = balance - Math.round(gd.blb * 100);
    assert.equal(gd.blab, gd.blb, label);
    assert.equal(record.bl, gd.bl, label);
    assert.equal(gd.aw, (balance - opening + bet) / 100, label);
    assert.equal(win, raw * gd.lcm, label);
    assert.equal(gd.lcm, multiplier(free, gd.lcc), label);
    assert.equal(gd.gwt, winType(win, bet), label);
    assertExact([record.twla, gd.tw, gd.np, gd.ctw], Array(4).fill(win / 100), label);
    assert.equal(gd.nst, nextStage(free, raw, gd.fs?.s ?? 0), label);
    assert.ok(gd.fstc && gd.fstc[st] > 0, label);
    if (last) {
      assert.equal(gd.blb, last.bl, label);
      assertExact(gd.fstc, { ...last.fstc, [st]: (last.fstc?.[st] ?? 0) + 1 }, label);
      assert.equal(gd.lcc - (free && last.st === config.cascade ? 0 : last.lcc), cats, label);
      assert.equal(gd.cwc, raw ? last.cwc + 1 : 0, label);
      assert.equal(Math.round(gd.ssaw * 100) - (st === config.free ? 0 : Math.round(last.ssaw * 100)), win, label);
    } else {
      assert.ok(gd.lcc >= cats, label);
      if (st === config.cascade) assert.equal(gd.ssaw, gd.aw, label);
      if (st === config.free) assert.equal(gd.ssaw, gd.tw, label);
      assert.equal(gd.cwc, raw ? (gd.fstc[config.cascade] ?? 0) + 1 : 0, label);
    }
    if (free) {
      const fs = gd.fs;
      assert.ok(fs, label);
      assert.equal(fs.nosa, extra, label);
      assert.equal(fs.lwa, raw / 100, label);
      assert.equal(fs.ts - fs.s, gd.fstc[config.free], label);
      if (last?.fs) {
        assert.equal(fs.ts - last.fs.ts, extra, label);
        assert.equal(Math.round(fs.aw * 100) - Math.round(last.fs.aw * 100), win, label);
      }
    } else {
      assertExact(gd.fs, extra ? { aw: 0, s: extra, ts: extra, lwa: 0, nosa: extra } : null, label);
    }
    // 未知的轮次与倍数先核对串内一致性，再去掉这两项，与正式盘面、中奖坐标、金额逐字比对。
    const turn = Object.values(gd.fstc).reduce((sum, n) => sum + n, 0);
    assert.ok(gd.hashr.startsWith(`${turn}:`), label);
    const body = gd.hashr.slice(gd.hashr.indexOf(":") + 1);
    for (const match of body.matchAll(/#MT#(\d+)#/g)) assert.equal(match[1], String(gd.lcm), label);
    assert.equal(hashResult(state, 0, bet, win), `0:${body.replaceAll(`#MT#${gd.lcm}#`, "#MT#0#")}`, label);
    credited += win;
    states.push(state);
    previous = state;
    last = gd;
  }
  assert.equal(last!.nst, config.base, `${name} sid=${last!.sid}`);
  return { states, credited };
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^89-.*\.json$/.test(name)).sort();
assert.ok(files.length);
const ids = new Set<string>();
const store = new MemoryStore();
const game = new Logic();
let groups = 0, paid = 0, partial = 0, missingHead = 0, missingTail = 0;
for (const name of files) {
  const capture: { groups: Group[]; counts: { bets: number; groups: number } } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  let wallet = 10_000_000;
  let count = 0;
  for (const group of capture.groups.reverse()) {
    groups++;
    const first = group.bd[0];
    const label = `${name} sid=${first.tid}`;
    const fragment = first.tid !== group.tid;
    for (const { gd, tid } of group.bd) {
      assert.equal(gd.sid, tid, `${name} sid=${tid}`);
      assert.equal(gd.psid, group.tid, `${name} sid=${tid}`);
      assert.ok(!ids.has(tid), `${name} sid=${tid}`);
      ids.add(tid);
      count++;
    }
    let states: Spin[] = [];
    let debit = 0, credited = 0;
    let previous = await store.locked(name, async (raw) => raw ? Spin.fromBinary(Buffer.from(raw, "base64")) : undefined);
    if (fragment) {
      missingHead++;
      partial += group.bd.length;
      assert.ok(group.bt < first.bt, label);
      ({ states, credited } = checkFragment(group, name, wallet));
      wallet = Math.round(group.bd.at(-1)!.bl * 100);
      previous = undefined;
    } else {
      if (previous && !game.complete(previous)) {
        // 缺尾不补转。下一局的开局钱包是唯一需要重新提供的外部基线。
        wallet = Math.round(first.gd.blb * 100);
        previous = undefined;
      }
      previous ??= game.gameInfo(wallet);
      assert.equal(group.bt, first.bt, label);
      for (const record of group.bd) {
        const { gd, tid, bt } = record;
        const logic = new LogicTest({ rl: gd.rl, trl: gd.trl, ebb: gd.ebb ?? {} });
        const accepted = logic.accept({ ...request, id: previous.sid }, previous);
        const { state, payout } = accepted.draw(tid, wallet - accepted.debit, noRandom);
        assertExact(logic.genRecord(state, bt), record, `${name} sid=${tid}`);
        wallet += payout - accepted.debit;
        debit += accepted.debit;
        credited += payout;
        if (accepted.debit) paid++;
        states.push(state);
        previous = state;
      }
      if (!game.complete(previous)) missingTail++;
    }
    const checkpoint = previous ? Buffer.from(Spin.toBinary(previous)).toString("base64") : null;
    await store.locked(name, (_, save) => save(checkpoint));
    const { bd, bt, ...summary } = group;
    assertExact({
      tid: states[0].psid, gid: config.id, cc: "PGC", gtba: debit / 100, gtwa: credited / 100,
      gtwla: (credited - debit) / 100,
      ge: game.events(states[0], states.length, states.at(-1)!, states.map(state => ({ state }))), mgcc: 0, fscc: 0,
    }, summary, label);
  }
  assertExact({ groups: capture.groups.length, bets: count }, capture.counts, name);
}
await store.close();

// 固定盘：首轴两条路、第二轴整块银框、第三轴仅顶轴命中。
const board: Board = {
  rl: [10,10,11,11,11, 10,10,10,10,12, 8,8,8,8,8, 7,7,7,7,7, 6,6,6,6,6, 5,5,5,5,5],
  trl: [2,10,4,5], ebb: { 1: { fp: 5, lp: 8, bt: 1, ls: 2 } },
};
const fixed = new LogicTest(board);
const initial = game.gameInfo(100_000);
const draw = fixed.accept(request, initial);
const hit = draw.draw("1", 98_800, noRandom).state;
assert.equal(hit.tw, 2.4);
assert.equal(hit.snww[10], 2);
assert.deepStrictEqual(hit.eb[1], { fp: 5, lp: 8, bt: 1, ls: 1 });
assert.deepStrictEqual(draw.draw("1", 98_800, noRandom).state, hit);
assert.throws(() => game.accept(request, hit), /STALE_SPIN/);
assert.throws(() => game.accept({ ...request, id: hit.sid, cs: 0.1 }, hit), /FREE_STAKE_LOCKED/);
assert.throws(() => generateRound(game, request, initial, 1199, 0, () => "1", noRandom), /INSUFFICIENT_BALANCE/);
for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
  assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
const scatters = new LogicTest({ ...board, trl: [1,1,1,1], rl: [1, ...board.rl.slice(1)] });
const trigger = scatters.accept(request, initial).draw("2", 0, noRandom).state;
assert.equal(trigger.fs?.s, 12);
const free = scatters.accept({ ...request, id: trigger.sid }, trigger);
assert.equal(free.debit, 0);
assert.throws(() => game.accept({ ...request, id: trigger.sid, ml: 3 }, trigger), /FREE_STAKE_LOCKED/);
const retrigger = free.draw("3", 0, noRandom).state;
assert.deepStrictEqual(retrigger.fs, { aw: 0, s: 23, ts: 24, lwa: 0, nosa: 12 });
assert.equal(retrigger.lcm, 2);
assert.equal(retrigger.psid, trigger.sid);
assert.equal(game.gameInfo(12345, retrigger).ci?.bl, 123.45);
assert.ok(Spin.equals(Spin.fromBinary(Spin.toBinary(retrigger)), retrigger));

// 用同一随机序列生成完整候选，校验各档位的归一化收益、续转预占与最终余额。
let reference: number | undefined;
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    let seed = 89001, id = 0, total = 0;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    let prior = game.gameInfo(100_000_000);
    for (let i = 0; i < 100; i++) {
      const before = Math.round(prior.bl * 100);
      const bet = { ...request, id: prior.sid, cs: coin / 100, ml };
      const plan = generateRound(game, bet, prior, before, 0, () => String(++id), random);
      const first = plan.spins[0];
      prior = plan.spins.at(-1)!.state;
      assert.equal(plan.debit, coin * ml * 20);
      assert.equal(prior.nst, 1);
      assert.equal(prior.psid, first.state.sid);
      assert.equal(Math.round(prior.aw * 100), plan.reserve + first.payout);
      assert.equal(Math.round(prior.bl * 100), before - plan.debit + plan.reserve + first.payout);
      total += plan.reserve + first.payout;
    }
    reference ??= total / (coin * ml);
    assert.equal(total / (coin * ml), reference);
  }
}
console.log({ files: files.length, groups, spins: ids.size, paid, strict: ids.size - partial, partial, missingHead, missingTail });
