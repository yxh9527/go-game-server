import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { DragonHatchBetRequest as Request, SlotGameInfoResponse as State } from "../../proto/84";
import { config } from "./config";
import { Logic } from "./logic";
import { drop, removalMask } from "./utils";

type Row = ReturnType<Logic["genRecord"]>;
interface Group {
  tid: string;
  gid: number;
  cc: string;
  bt: number;
  gtba: number;
  gtwa: number;
  gtwla: number;
  bd: Row[];
  ge: number[];
  fscc: number;
  mgcc: number;
}

const request = Request.create({ id: "0", cs: 0.3, ml: 2, wk: "0_C", pf: 2, btt: 2 });
const noRandom = (): never => assert.fail("回放不允许额外抽取符号");

class LogicTest extends Logic {
  private readonly boards: number[][];

  /** 只保存停轴符号。选择请求不消耗盘面。 */
  constructor(boards: number[][]) {
    super();
    this.boards = boards;
  }

  /** 返回可写副本；续转盘的保留格仍由正式逻辑自行下落。 */
  protected override genSymbol() {
    const rl = this.boards.shift();
    assert.equal(rl?.length, 20);
    return rl!.slice();
  }

  /** 从缺页边界开始独立推演整段。没有免费初值时只计算单把增量，见到选择后恢复正式续转。 */
  fragment(group: Group, ft: number, depth: number) {
    const first = group.bd[0].gd;
    let cents = Math.round(first.blb * 100);
    let prior: State | undefined;
    return group.bd.map(({ tid, bt }) => {
      const st = prior?.nst ?? first.st;
      if (prior?.fs) {
        const next = this.accept({ ...request, id: prior.sid }, prior);
        const { state, payout } = next.draw(tid, cents, noRandom);
        prior = state;
        cents += payout;
        return { row: this.genRecord(state, bt), state, payout };
      }
      const rl = st === config.selection && prior ? prior.rl : this.genSymbol();
      const mask = prior ? removalMask(prior.wp) : 0;
      const rns = mask ? drop(prior!.rl, rl, mask) : {};
      const result = this.outcome(request, st, ft, depth, rl);
      const { state, payout } = this.finish(result, tid, group.tid, cents);
      state.rns = rns;
      prior = state;
      cents += payout;
      if (state.nst !== config.selection) depth = state.cwc;
      return { row: this.genRecord(state, bt), state, payout, award: result.award, used: result.used };
    });
  }
}

/** 只去掉需要前页基数的量及另行核对的字段；校验串仍逐字符比较盘面和全部奖项。 */
function observable({ gd, ...row }: Row, unknownRefill: boolean) {
  const { aw, ssaw, fs, fstc, hashr, rns, nst, ...detail } = gd;
  return { ...row, gd: { ...detail, hashr: hashr.slice(hashr.indexOf(":") + 1), rns: unknownRefill ? undefined : rns } };
}

/** 缺少开局时既不猜测前序奖金和次数，也不用样本筛选盘面再推进下一把。 */
function replayFragment(group: Group, file: string) {
  const { bd } = group;
  const first = bd[0].gd;
  const falling = first.st === config.cascade || first.st === config.freeCascade;
  const depths = first.st === config.free ? [0] : falling ? [1, 2, 3] : [0, 1, 2, 3];
  const selection = bd.find(({ gd }) => gd.st === config.selection);
  // 选择行只提供玩家的 pft；连选择也缺失时，三个选项各自推演到片段末尾。
  const options = selection ? [selection.gd.fs!.ft] : config.options.map((_, index) => index);
  const boards = bd.filter((r, i) => !i || r !== selection).map(({ gd }) => gd.rl);
  const paths = options.flatMap((ft) => depths.map((depth) => {
    const trace = new LogicTest(boards.slice()).fragment(group, ft, depth);
    return { ft, depth, trace };
  }));
  // 所有路径已生成完毕。只在断言阶段按可观察字段检查是否存在整段一致的路径。
  let matches = paths;
  for (const [i, record] of bd.entries()) {
    const unknownRefill = !i && falling;
    assertSameFields(matches[0].trace[i].row.gd, record.gd, `${file} sid=${record.tid}.gd`);
    const expected = observable(record, unknownRefill);
    const next = matches.filter(({ trace }) => isDeepStrictEqual(observable(trace[i].row, unknownRefill), expected));
    assertExact(observable((next[0] ?? matches[0]).trace[i].row, unknownRefill), expected,
      `${file} sid=${record.tid}`);
    matches = next;
  }
  const { trace, ft, depth } = matches[0];
  let win = 0;
  for (const [i, { tid, gd }] of bd.entries()) {
    const label = `${file} sid=${tid}`;
    const { state, payout, award, used } = trace[i];
    const { st, nst, aw, ssaw, fs, fstc, hashr, rns } = gd;
    const prior = bd[i - 1]?.gd;
    assert.ok(fstc && fstc[st] > 0, label);
    assert.ok(Object.values(fstc).every((n) => Number.isSafeInteger(n) && n > 0), label);
    assert.equal(hashr.split(":")[0], String(Object.values(fstc).reduce((a, b) => a + b, 0)), label);
    if (prior) {
      const counters = { ...prior.fstc };
      counters[st] = (counters[st] ?? 0) + 1;
      assertExact(fstc, counters, label);
      assert.equal(Math.round((aw - prior.aw) * 100), payout, label);
    } else {
      assert.ok(aw >= state.tw && aw >= ssaw, label);
      if (st === config.selection || st === config.cascade) {
        assert.equal(Math.min(fstc[config.cascade] ?? 0, 3), depth, label);
      }
      if (st === config.freeCascade) assert.ok(fstc[st] >= depth, label);
      if (falling) {
        // 前一盘不可见，首把补位只能核对轴、长度以及顶部符号顺序。
        assertExact(Object.keys(rns!), ["0", "1", "2", "3", "4"], label);
        for (const [key, list] of Object.entries(rns!)) {
          assert.ok(list.length <= 3, label);
          assertExact(list, gd.rl.slice(+key * 4, +key * 4 + list.length).reverse(), label);
        }
      }
    }
    const cascade = st === config.cascade || st === config.freeCascade;
    if (!cascade || prior) assert.equal(Math.round((ssaw - (cascade ? prior!.ssaw : 0)) * 100), payout, label);
    if (state.fs || st === config.cascade) {
      assertExact(fs, trace[i].row.gd.fs, label);
      assert.equal(nst, state.nst, label);
    } else {
      assert.ok(fs && fs.s >= 0 && fs.s <= fs.ts && fs.aw >= state.tw, label);
      assert.ok(award !== undefined && used !== undefined, label);
      assert.equal(fstc[config.selection], 1, label);
      assert.equal(fs.ft, ft, label);
      assert.equal(fs.as, award, label);
      assert.equal(fs.ts - fs.s, fstc[config.free], label);
      if (!fstc[config.cascade]) assert.equal(aw, fs.aw, label);
      if (prior?.fs) {
        assertExact({
          remaining: fs.s - prior.fs.s, total: fs.ts - prior.fs.ts,
          cents: Math.round((fs.aw - prior.fs.aw) * 100),
        }, { remaining: award - used, total: award, cents: payout }, label);
      }
      assert.equal(nst, state.nst === config.free && !fs.s ? config.base : state.nst, label);
    }
    if (i + 1 < bd.length) assert.equal(nst, trace[i + 1].state.st, label);
    win += payout;
  }
  return { win, ge: logic.events(trace[0].state, trace.length, trace.at(-1)!.state) };
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^84-.*\.json$/.test(name));
assert.ok(files.length);
const store = new MemoryStore();
const logic = new Logic();
const ids = new Map<string, Row>();
let spins = 0, paid = 0, choices = 0, fragments = 0, partialRows = 0, missingTail = 0;
for (const file of files) {
  const { groups, counts, gid }: { groups: Group[]; counts: { groups: number; bets: number }; gid: string } =
    JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  assert.equal(gid, String(config.id), file);
  assertExact(counts, { groups: groups.length, bets: groups.reduce((n, g) => n + g.bd.length, 0) }, file);
  let start = true;
  let lastTime = 0;
  let lastBalance: number | undefined;
  for (const group of groups.reverse()) {
    const first = group.bd[0];
    const label = `${file} sid=${first.tid}`;
    const fragment = first.tid !== group.tid;
    let cost = 0, win = 0, ge: number[];
    let checkpoint: string | null = null;
    assert.ok(group.bt >= lastTime && group.bt <= first.bt, label);
    if (!fragment && lastBalance !== undefined) assert.equal(first.gd.blb, lastBalance, label);
    for (const row of group.bd) {
      const key = `${file} sid=${row.tid}`;
      assert.ok(row.bt >= lastTime, key);
      lastTime = row.bt;
      assert.equal(row.gd.psid, group.tid, key);
      assert.equal(row.tid, row.gd.sid, key);
      const duplicate = ids.get(row.tid);
      if (duplicate) assertExact(row, duplicate, key);
      ids.set(row.tid, row);
      spins++;
      if (row.gd.st === config.selection) choices++;
    }
    if (fragment) {
      fragments++;
      partialRows += group.bd.length;
      ({ win, ge } = replayFragment(group, file));
    } else {
      paid++;
      assert.equal(group.bt, first.bt, label);
      let previous: State = await store.locked(file, async (raw) => raw
        ? State.fromBinary(Buffer.from(raw, "base64"))
        : logic.gameInfo(start ? 10_000_000 : Math.round(first.gd.blb * 100)));
      let main: State | undefined;
      for (const row of group.bd) {
        const { gd, tid, bt } = row;
        const key = `${file} sid=${tid}`;
        assert.equal(previous.nst, gd.st, key);
        assert.equal(tid === group.tid, previous.nst === config.base, key);
        const game = new LogicTest(previous.nst === config.selection ? [] : [gd.rl]);
        // 选择行的 ft 是原始 pft 选项索引；此后只从上一把生成的 fs 读取选项。
        const pft = previous.nst === config.selection ? gd.fs!.ft : 0;
        const accepted = game.accept({ ...request, id: previous.sid, pft }, previous);
        const result = accepted.draw(tid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
        const record = game.genRecord(result.state, bt);
        assertExact(record, row, key);
        cost += accepted.debit;
        win += result.payout;
        previous = result.state;
        main ??= previous;
      }
      ge = logic.events(main!, group.bd.length, previous);
      if (logic.complete(previous)) checkpoint = Buffer.from(State.toBinary(previous)).toString("base64");
    }
    const tail = group.bd.at(-1)!.gd;
    if (tail.nst !== config.base) missingTail++;
    lastBalance = tail.nst === config.base ? tail.bl : undefined;
    await store.locked(file, (_, save) => save(checkpoint));
    start = false;
    const { tid: _tid, bd: _bd, bt: _bt, ...summary } = group;
    assertExact(summary, {
      gid: config.id, cc: "PGC", ge, mgcc: 0, fscc: 0,
      gtba: cost / 100, gtwa: win / 100, gtwla: (win - cost) / 100,
    }, label);
  }
}
await store.close();

const initial = logic.gameInfo(10_000_000);
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = logic.accept({ ...request, cs: c / 100, ml }, initial);
    assert.equal(accepted.debit, c * ml * 20);
    const result = accepted.draw("1", 0, (n) => n - 1);
    assert.equal(result.payout, 20 * 50 * c * ml);
    assert.equal(result.state.gwt, 4);
    assert.deepStrictEqual(result.state.wp[20].Value, [1, 7, 9, 15, 17]);
  }
}
for (const change of [{ cs: NaN }, { cs: 0 }, { cs: 0.30001 }, { ml: 1.5 }, { ml: 0 }, { ml: 11 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => logic.accept({ ...request, pft: 1 }, initial), /INVALID_SELECTION/);
assert.throws(() => logic.planRound(request, initial, 1199, 0, noRandom, noRandom), /INSUFFICIENT_BALANCE/);

// 隐藏格不触发夺宝；四个可见夺宝按选项加转。不同轴固定成不同符号以排除线奖。
const blank = [1,2,2,2, 1,3,3,3, 1,4,4,4, 1,5,5,5, 1,6,6,6];
const bonus = [8,1,2,2, 8,1,3,3, 8,1,4,4, 8,1,5,5, 8,6,6,6];
const wild = [6,2,3,4, 7,0,6,7, 5,2,5,8, 8,3,4,5, 8,6,7,8];
const boards = [bonus];
for (const count of [24, 12, 6]) {
  boards.push(bonus, wild, ...Array<number[]>(2 * count - 1).fill(blank));
}
let serial = 0;
const plan = new LogicTest(boards).planRound(request, initial, 1200, 100, () => String(++serial), (n) => n - 1);
assert.equal(boards.length, 0);
assert.equal(plan.spins[0].state.nst, config.selection);
const choose = { ...request, id: plan.spins[0].state.sid };
assert.throws(() => logic.choose(plan, 100), /SELECTION_PENDING/);
assert.throws(() => logic.choose(plan, 100, request), /STALE_SPIN/);
assert.throws(() => logic.choose(plan, 100, { ...choose, ml: 1 }), /FREE_STAKE_LOCKED/);
for (const pft of [-1, 3, 1.5]) assert.throws(() => logic.choose(plan, 100, { ...choose, pft }), /INVALID_SELECTION/);
const payouts: number[] = [];
for (const [pft, count] of [24, 12, 6].entries()) {
  const selected = logic.choose(plan, 200, { ...choose, pft });
  assert.deepStrictEqual(logic.choose(plan, 200, { ...choose, pft }), selected);
  const { spins: turns } = selected;
  assert.equal(turns[1].state.fs?.s, count);
  assert.equal(turns[2].state.fs?.as, count);
  assert.equal(turns[2].state.fs?.s, 2 * count - 1);
  assert.equal(turns[3].state.tw, [30, 90, 180][pft]);
  assert.deepStrictEqual(turns[3].state.wp[2].Value, [1, 5, 9]);
  assert.equal(turns[4].state.cbf?.m, [2, 6, 12][pft]);
  assert.equal(turns[4].state.cbf?.sc, 0);
  const last = turns.at(-1)!.state;
  assert.equal(last.fs?.s, 0);
  assert.equal(last.nst, config.base);
  assert.equal(last.psid, choose.id);
  assert.equal(last.bl, turns[3].state.tw);
  assert.equal(turns.reduce((sum, turn) => sum + turn.state.tb, 0), 12);
  payouts.push(turns.reduce((sum, turn) => sum + turn.payout, 0));
  for (const { state, bt } of turns.slice(0, 5)) {
    assert.deepStrictEqual(logic.genRecord(State.fromBinary(State.toBinary(state)), bt), logic.genRecord(state, bt));
  }
}
assert.equal(plan.reserve, Math.max(...payouts));
assert.equal(logic.choose(plan, 30100).spins[1].state.fs?.ft, 2);
assert.equal(logic.choose(plan, 30101, choose).spins[1].state.fs?.ft, 2);
assert.equal(logic.choose(plan, 30099, choose).spins[1].state.fs?.ft, 0);
assert.deepStrictEqual(logic.choose(plan, 30100, choose), logic.choose(plan, 30100));
assert.ok(logic.choose(plan, 30101).spins.slice(1).every((turn) => turn.bt === 30100));

// 夺宝与线奖同盘时，先做完两次消除。第二次中奖来自三个缓存格，不得提前进入选择。
const simultaneous = [8,2,1,4, 8,0,6,7, 8,2,5,8, 8,3,1,5, 8,6,7,1];
const chained = new LogicTest([simultaneous, wild, blank, ...Array<number[]>(35).fill(blank)]);
const delayed = chained.planRound(request, initial, 1200, 100, () => String(++serial), () => 0);
assert.deepStrictEqual(delayed.spins.map(({ state }) => [state.st, state.nst, state.cbf?.m, state.tw]), [
  [1, 4, 1, 30], [4, 4, 2, 3.6], [4, 3, 3, 0],
]);
assert.equal(delayed.reserve, 360);
const trigger = delayed.spins[2].state;
assert.throws(() => logic.choose(delayed, 200, { ...request, id: delayed.spins[0].state.sid }), /STALE_SPIN/);
const resolved = logic.choose(delayed, 200, { ...request, id: trigger.sid, pft: 2 });
assert.deepStrictEqual(resolved.spins[3].state.rl, trigger.rl);
assert.equal(resolved.spins[3].state.cbf?.m, 3);
assert.equal(resolved.spins.at(-1)!.state.bl, 33.6);
assert.deepStrictEqual(logic.events(resolved.spins[0].state, resolved.spins.length, resolved.spins.at(-1)!.state), [1, 2, 11]);
assert.throws(() => logic.planRound(request, initial, 1200, 0, () => String(++serial), n => n - 1), /ROUND_TOO_LONG/);

// 同一固定种子跨档位重走真实随机卷轴、预占和选支，核对整局守恒及归一化回报。
let reference: number | undefined;
for (const [cs, ml] of [[0.03, 1], [0.3, 2], [0.9, 10]]) {
  let seed = 84001;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 2 ** 32);
  };
  let previous = initial, cents = 10_000_000, debit = 0, payout = 0;
  for (let i = 0; i < 1000; i++) {
    const input = { ...request, id: previous.sid, cs, ml };
    const candidate = logic.planRound(input, previous, cents, i, () => String(++serial), random);
    const round = candidate.choice ? logic.choose(candidate, i + 1, {
      ...input, id: candidate.spins.at(-1)!.state.sid, pft: random(3),
    }) : candidate;
    const total = round.spins.reduce((sum, turn) => sum + turn.payout, 0);
    const rest = total - round.spins[0].payout;
    if (candidate.choice) assert.ok(rest <= round.reserve);
    else assert.equal(rest, round.reserve);
    previous = round.spins.at(-1)!.state;
    cents += total - round.debit;
    assert.equal(previous.bl, cents / 100);
    assert.equal(previous.aw, total / 100);
    assert.ok(logic.complete(previous));
    debit += round.debit;
    payout += total;
  }
  const rtp = payout / debit;
  reference ??= rtp;
  assert.equal(rtp, reference);
  console.log({ cs, ml, rounds: 1000, stake: debit / 100, win: payout / 100, rtp, target: "未提供" });
}
console.log({ files: files.length, spins, unique: ids.size, paid, choices, fragments, partialRows, missingTail });
