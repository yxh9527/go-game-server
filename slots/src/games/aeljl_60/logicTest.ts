import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { advance, freeProgress, Logic, nextStage, type State } from "./logic";
import { evaluate, grade, hashResult, tumble, type Board, type Panel } from "./utils";

// 所有样本均采用同一档位。测试只注入原始盘面和外部上下文。
const request = { id: "0", cs: 0.3, ml: 2 };
const unit = Math.round(request.cs * 100) * request.ml;
const bet = unit * config.baseBet;
const noRandom = (): never => assert.fail("回放中出现未记录的随机抽取");
type Row = SlotRecord["bd"][number] & { gd: State & { hashr: string; ge: number[] } };
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };

class LogicTest extends Logic {
  private readonly board: Board;

  /** 仅保留停轴图案和新盘的块形，不接收计奖结果或局状态。 */
  constructor(board: Board) {
    super();
    this.board = board;
  }

  /** 无前置盘面时从原始图案和框起算，连消时仅按正式逻辑要求提供新抽取的格子。 */
  protected override genSymbol(previous: State) {
    return this.symbols(previous.nst, previous);
  }

  /** 主转和免费新转使用整盘，续转的保留格、边框、位移全部来自上一把结算。 */
  private symbols(st: number, prior?: Panel) {
    if (prior && (st === config.cascade || st === config.freeCascade)) {
      return tumble(prior, pos => this.board.orl[pos]);
    }
    return { ...this.board, rs: null };
  }

  /** 断页片段仍用正式判奖和掉落算法，缺失的前缀不补造为正常局。 */
  fragment(st: number, prior?: Panel) {
    const board = this.symbols(st, prior);
    return { ...evaluate(board, unit), rs: board.rs };
  }
}

/** 缺头时不能独立恢复首把的旧盘、轮次、累计额和免费进度，逐项验证可见部分及相邻记录的差值。 */
function replayTail(group: Group, name: string, opening?: number) {
  let prior: Panel | undefined;
  let last: State | undefined;
  let total = 0;
  const events = new Set<number>();
  // 从普通连消开始的片段仍能完整计算后面触发的免费局。已经在免费局中的片段
  // 缺少触发盘与先前连消次数，只核对倍率、奖金、余额及累计值之间的关系。
  let stage = group.bd[0].gd.st;
  const missingFree = stage === config.free || stage === config.freeCascade;
  let progress: State["fs"] = null;
  let balance = Math.round(group.bd[0].gd.blb * 100);
  for (const row of group.bd) {
    const { gd, tid } = row;
    const label = `${name} sid=${tid}`;
    const { orl, ebb, st, nst, fs, fstc, hashr, rs, aw, ssaw, cwc, blb, bl, tw, ...rest } = gd;
    assert.equal(st, stage, label);
    assert.equal(blb, balance / 100, label);
    const game = new LogicTest({ orl, ebb });
    const result = game.fragment(stage, prior);
    const { panel, raw, scatter } = result;
    const step = advance(stage, scatter, raw > 0);
    if (!missingFree) {
      progress = freeProgress(progress, step, raw);
      assertExact(fs, progress, label);
    }
    // 缺失免费前缀时无法独立确定绝对派彩，钱包差仅用于检查各字段一致性。
    const cents: number = missingFree ? Math.round(bl * 100) - balance : raw * (progress?.m ?? 1);
    balance += cents;
    assert.equal(bl, balance / 100, label);
    if (opening !== undefined) assert.equal(aw, (balance - opening + bet) / 100, label);
    const { orl: _orl, ebb: _ebb, ...detail } = panel;
    assertExact(panel.orl, orl, label);
    assertExact(panel.ebb, ebb, label);
    assertExact({ ...detail, sid: tid, psid: group.tid, cs: request.cs, ml: request.ml,
      wt: "C", wk: "0_C", pf: 2, wid: 0, ge: step.ge, tb: 0, tbb: bet / 100, blab: blb,
      ctw: cents / 100, np: cents / 100, gwt: grade(cents, bet), pcwc: 0,
      pmt: null, ab: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null }, rest, label);
    const { gd: _gd, bt: _bt, ...record } = row;
    assertExact(record, { tid, tba: 0, twla: cents / 100, bl: balance / 100 }, label);
    assert.equal(tw, cents / 100, label);
    assert.equal(raw * (fs?.m ?? 1), cents, label);
    assert.ok(fstc && fstc[st] > 0, label);
    for (const [key, count] of Object.entries(fstc)) {
      assert.ok([4, 21, 22].includes(Number(key)) && Number.isSafeInteger(count) && count > 0, label);
    }
    const turn = Object.values(fstc).reduce((a, b) => a + b, 0);
    assert.equal(hashr.split(":")[0], String(turn), label);
    const body = hashr.slice(hashr.indexOf(":") + 1);
    if (missingFree) {
      for (const match of body.matchAll(/#MT#(\d+)#/g)) assert.equal(match[1], String(fs?.m), label);
      assert.equal(body.replace(/#MT#\d+#/g, "#MT#1#"), hashResult(0, panel, bet, 1, cents).slice(2), label);
    } else {
      assert.equal(body, hashResult(0, panel, bet, progress?.m ?? 1, cents).slice(2), label);
    }
    if (prior || st === config.free) assertExact(result.rs, rs, label);
    else {
      assert.ok(rs, label);
      assertSameFields(rs, { rns: [], espt: {}, esst: {}, bweb: {} }, `${label}.gd.rs`);
      assert.equal(rs.rns.length, 6, label);
      rs.rns.forEach((col, i) => assertExact(col, orl.slice(6*i, 6*i + col.length), label));
      for (const [key, move] of Object.entries(rs.espt)) {
        assertExact(move.np, panel.esb?.[key], label);
        assert.ok(move.np[0] > move.op[0], label);
        assertExact(move.op.map(p => p + move.np[0] - move.op[0]), move.np, label);
      }
      for (const [key, frame] of Object.entries(rs.bweb)) {
        assertExact([frame.bt, frame.ls, rs.esst[key]?.ns], [1, 0, config.wild], label);
        assert.ok(!ebb?.[key] && frame.lp > frame.fp && Math.floor(frame.lp / 6) === Math.floor(frame.fp / 6), label);
      }
      for (const [key, change] of Object.entries(rs.esst)) {
        assert.ok(change.os >= 2 && change.os < config.payouts.length, label);
        if (!rs.bweb[key]) {
          const frame = ebb?.[key];
          assert.ok(frame && frame.bt === 1 && frame.ls === 1, label);
          assert.equal(change.ns, orl[frame.fp], label);
        }
      }
    }
    if (last) {
      assert.equal(last.nst, st, label);
      assert.equal(last.bl, blb, label);
      assert.equal(Math.round((aw - last.aw) * 100), cents, label);
      assertExact(fstc, { ...last.fstc, [st]: (last.fstc?.[st] ?? 0) + 1 }, label);
    }
    if (!raw) assert.equal(cwc, 0, label);
    else if (st === config.cascade) assert.equal(cwc, turn + 1, label);
    else if (last || st === config.free) assert.equal(cwc, (last?.cwc ?? 0) + 1, label);
    else assert.ok(cwc > 0, label);
    if (st === config.free) assert.equal(ssaw, tw, label);
    else if (last) assert.equal(Math.round((ssaw - last.ssaw) * 100), cents, label);
    if (st === config.cascade) {
      assert.equal(aw, ssaw, label);
      assertExact({ [st]: turn }, fstc, label);
    }
    if (missingFree) {
      assert.ok(fs, label);
      assertSameFields(fs, { aw: 0, s: 0, ts: 0, m: 0, nm: 0, lwa: 0, nosa: 0 }, `${label}.gd.fs`);
      assert.equal(fs.nosa, step.added, label);
      assert.equal(fs.lwa, raw / 100, label);
      assert.equal(fs.m, 1 + (fstc[config.freeCascade] ?? 0), label);
      assert.equal(fs.nm, fs.m + Number(raw > 0), label);
      assert.equal(fs.s, fs.ts - fstc[config.free], label);
      assert.ok(fs.s >= 0 && fs.aw <= aw && ssaw <= fs.aw, label);
      if (last?.fs) {
        assert.equal(fs.m, last.fs.nm, label);
        assert.equal(fs.ts, last.fs.ts + step.added, label);
        assert.equal(fs.s, last.fs.s + step.delta, label);
        assert.equal(Math.round((fs.aw - last.fs.aw) * 100), cents, label);
      }
    }
    // 这些缺头组均有末把。缺少免费次数基线时，直接用是否还有下一条验证结束点。
    const hasFree: boolean = missingFree ? row !== group.bd.at(-1) : Boolean(progress?.s);
    stage = nextStage(step, hasFree);
    if (fs && !step.cascade) assert.equal(fs.s > 0, hasFree, label);
    assert.equal(nst, stage, label);
    for (const e of step.ge) events.add(e);
    prior = panel;
    last = gd;
    total += cents;
  }
  assert.equal(last?.nst, config.base, `${name} sid=${group.bd.at(-1)!.tid}`);
  return { win: total, ge: [...events].sort((a,b) => a-b), balance, missingFree };
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter(f => /^60-.*\.json$/.test(f)).sort();
assert.ok(files.length);
const logic = new Logic();
const store = new MemoryStore();
const seen = new Set<string>();
let groupsSeen = 0, spins = 0, fragments = 0, partial = 0, truncated = 0, missingFreeSpins = 0;
for (const name of files) {
  const { groups, gid, counts }: { groups: Group[]; gid: string; counts: { groups: number; bets: number } } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(gid, String(config.id), name);
  const ids = new Set<string>();
  let lastTime = 0;
  for (const group of groups.reverse()) {
    const label = `${name} sid=${group.bd[0].tid}`;
    const previousTime = lastTime;
    const fragment = group.bd[0].tid !== group.tid;
    for (const { tid, bt, gd } of group.bd) {
      const where = `${name} sid=${tid}`;
      assert.equal(gd.sid, tid, where);
      assert.equal(gd.psid, group.tid, where);
      assert.ok(bt >= lastTime && !ids.has(tid), where);
      ids.add(tid);
      seen.add(tid);
      lastTime = bt;
    }
    let debit = 0, win = 0;
    let ge: number[];
    // 跨页断档超过四分钟，或上一组缺尾时才重新取钱包基线。
    const priorState = await store.locked(name, async raw => raw ? JSON.parse(raw) as State : undefined);
    const checkpoint = priorState && logic.complete(priorState) && group.bt - previousTime <= 4 * 60_000
      ? priorState : undefined;
    if (fragment) {
      assert.ok(group.bt < group.bd[0].bt, label);
      const tail = replayTail(group, name, checkpoint && Math.round(checkpoint.bl * 100));
      ({ win, ge } = tail);
      fragments++;
      partial += group.bd.length;
      if (tail.missingFree) missingFreeSpins += group.bd.length;
      // 缺头组已结束，下一局只继承核对过的钱包余额。
      await store.locked(name, (_, save) => save(JSON.stringify(logic.gameInfo(tail.balance))));
    } else {
      assert.equal(group.bt, group.bd[0].bt, label);
      let prior: State = checkpoint ?? logic.gameInfo(Math.round(group.bd[0].gd.blb * 100));
      let first: State | undefined;
      for (const row of group.bd) {
        const { gd, tid, bt } = row;
        const game = new LogicTest({ orl: gd.orl, ebb: gd.ebb });
        const accepted = game.accept({ ...request, id: prior.sid }, prior);
        const { state, payout } = accepted.draw(tid, Math.round(prior.bl * 100) - accepted.debit, noRandom);
        assertExact(state, gd, `${name} sid=${tid} Spin`);
        assertExact(game.genRecord(state, bt), row, `${name} sid=${tid}`);
        first ??= state;
        prior = state;
        debit += accepted.debit;
        win += payout;
      }
      ge = logic.events(first!, group.bd.length, prior);
      if (!logic.complete(prior)) truncated++;
      await store.locked(name, (_, save) => save(JSON.stringify(prior)));
    }
    const { bd, bt, tid, ...summary } = group;
    assertExact({ gid: config.id, cc: "PGC", gtba: debit / 100, gtwa: win / 100,
      gtwla: (win - debit) / 100, mgcc: 0, fscc: 0, ge }, summary, label);
    groupsSeen++;
    spins += bd.length;
  }
  assertExact({ groups: groups.length, bets: ids.size }, counts, name);
}
await store.close();

const initial = logic.gameInfo(10_000_000);
const { ci: _ci, ...initialSpin } = initial;
assertExact(initialSpin, JSON.parse(readFileSync(new URL("init_60.json", dir), "utf8")), "init_60.json sid=0 GameInfo");
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { cs: 1 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(logic, request, initial, 1199, 0, () => "1", noRandom), /INSUFFICIENT_BALANCE/);

// 固定随机序列验证全部档位的扣费、归一化派彩、预占与重复生成。
let reference: number[] | undefined;
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    let seed = 60001, serial = 0;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed * max / 2 ** 32);
    };
    let state: State = initial;
    const result: number[] = [];
    for (let i = 0; i < 32; i++) {
      const plan = generateRound(logic, { id: state.sid, cs: coin / 100, ml }, state,
        10_000_000, 0, () => String(++serial), random);
      assert.equal(plan.debit, coin * ml * 20);
      assert.equal(plan.reserve, plan.spins.slice(1).reduce((sum, turn) => sum + turn.payout, 0));
      state = plan.spins.at(-1)!.state;
      assert.ok(logic.complete(state));
      assert.equal(Math.round(state.bl * 100), 10_000_000 - plan.debit + plan.spins[0].payout + plan.reserve);
      for (const spin of plan.spins) result.push(spin.payout / (coin * ml));
    }
    reference ??= result;
    assert.deepStrictEqual(result, reference);
  }
}
assert.ok(reference?.some(n => n > 0));

// 四个夺宝、额外夺宝及免费模式重触发。相同前驱重算须稳定，失效前驱不能再推进。
const plain = Array.from({ length: 36 }, (_, i) => 2 + Math.floor(i / 6));
for (const count of [3, 4, 5, 6]) {
  const orl = plain.slice();
  for (let c = 0; c < count; c++) orl[c * 6] = config.scatter;
  const game = new LogicTest({ orl, ebb: null });
  const paid = game.accept(request, initial);
  const first = paid.draw("1", 0, noRandom);
  assert.deepStrictEqual(first, paid.draw("1", 0, noRandom));
  assert.throws(() => game.accept(request, first.state), /STALE_SPIN/);
  if (count === 3) {
    assert.ok(game.complete(first.state));
    assert.equal(first.state.fs, null);
    continue;
  }
  const awarded = [15, 17, 19][count - 4];
  assert.equal(first.state.fs?.s, awarded);
  assert.throws(() => game.accept({ ...request, id: "1", ml: 1 }, first.state), /FREE_STAKE_LOCKED/);
  const free = game.accept({ ...request, id: "1" }, first.state);
  assert.equal(free.debit, 0);
  const next = free.draw("2", 0, noRandom).state;
  assert.equal(next.psid, "1");
  assert.equal(next.fs?.ts, 2 * awarded);
  assert.equal(next.fs?.s, 2 * awarded - 1);
}

// 两个首轴图案共用单格百搭，第 3 轴的三格银框只算一条路。
const board = plain.slice();
board[1] = 3;
board[6] = 0;
board.fill(2, 12, 15);
board[15] = 3;
const framed = new LogicTest({ orl: board, ebb: { 1: { fp: 12, lp: 14, bt: 1, ls: 2 } } });
const hit = framed.accept(request, initial).draw("1", 0, noRandom);
assert.equal(hit.payout, (5 * 30 + 6 * 20) * 60);
assert.equal(hit.state.eb?.[1].ls, 1);
assert.ok(!hit.state.ptbr?.includes(12));
assert.equal(hit.state.ptbr?.filter(p => p === 6).length, 1);
assert.throws(() => logic.accept({ ...request, id: "1", cs: 0.1 }, hit.state), /FREE_STAKE_LOCKED/);
assert.throws(() => generateRound(logic, { ...request, id: "1" }, hit.state, 1200, 0, () => "2", noRandom), /INVALID_PAID_SPIN/);
// 第 15 次免费旋转命中银框，随后金框拆为三个独立百搭。剩余次数为零仍要连续升倍、结清。
const trigger = plain.slice();
for (const pos of [0, 6, 12, 18]) trigger[pos] = config.scatter;
let current = new LogicTest({ orl: trigger, ebb: null }).accept(request, initial).draw("1", 0, noRandom).state;
let serial = 1;
/** 以前一把正式结算结果推进免费旋转，每一把都必须锁定同一个付费局。 */
function continueFree(board: Board) {
  const next = new LogicTest(board).accept({ ...request, id: current.sid }, current);
  assert.equal(next.debit, 0);
  const draw = next.draw(String(++serial), Math.round(current.bl * 100), noRandom);
  current = draw.state;
  assert.equal(current.psid, "1");
  return draw.payout;
}
for (let i = 0; i < 14; i++) assert.equal(continueFree({ orl: plain, ebb: null }), 0);
const silver = plain.slice();
silver[6] = 2;
silver.fill(2, 12, 15);
assert.equal(continueFree({ orl: silver, ebb: { 1: { fp: 12, lp: 14, bt: 1, ls: 2 } } }), 6 * 30 * unit);
assert.deepStrictEqual([current.fs?.s, current.fs?.nm, current.nst], [0, 2, config.freeCascade]);
assert.equal(continueFree({ orl: Array(36).fill(8), ebb: null }), 6 * 4 * unit * 2);
assert.deepStrictEqual(current.rs?.esst, { 1: { os: 2, ns: 8 } });
assert.deepStrictEqual(current.rl.slice(12, 15), [0, 0, 0]);
assert.equal(continueFree({ orl: Array(36).fill(9), ebb: null }), 6 * 3 * 4 * unit * 3);
assert.deepStrictEqual(current.rs?.bweb, { 1: { fp: 12, lp: 14, bt: 1, ls: 0 } });
assert.equal(continueFree({ orl: plain, ebb: null }), 0);
assert.ok(logic.complete(current));
assert.deepStrictEqual(current.fs, { s: 0, ts: 15, aw: 266.4, m: 4, nm: 4, lwa: 0, nosa: 0 });
assert.equal(current.bl, 266.4);
console.log({ files: files.length, groups: groupsSeen, spins, unique: seen.size,
  strict: spins - partial, fragments, partial, missingFreeSpins, truncated,
  stakes: config.coinCents.length * config.levels.length });
