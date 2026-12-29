import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import type { SlotRecord } from "../../rpc/types";
import { SlotCommonResponse as Spin, WildBountyShownDownBetRequest as Request } from "../../proto/135";
import { config } from "./config";
import { Logic, type State } from "./logic";

const request = Request.create({ id: "0", cs: 0.3, ml: 2, wk: "0_C", pf: 2, btt: 2 });
const noRandom = () => assert.fail("样本回放不允许额外随机抽取");

type Symbols = { orl: number[]; gsb: number[] | null };
type Row = SlotRecord["bd"][number] & {
    gd: Symbols & Pick<Spin, "sid" | "psid" | "blb" | "aw" | "ssaw" | "hashr" | "cwc" | "st" | "nst" | "gm" | "ngm"> & {
    rns: number[][] | null;
    fs: Spin["fs"] | null;
    fstc: Spin["fstc"] | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };

class LogicTest extends Logic {
  private readonly symbols: Symbols;

  /** 盘面输入仅含转化前符号和金框，不使用中奖后盘面。 */
  constructor(symbols: Symbols) {
    super();
    this.symbols = symbols;
  }

  /** 连消只取正式逻辑要求的顶部新符号，留在盘中的符号和金框必须从上把重新下落。 */
  protected override genSymbol(_st: number, column: number, count: number) {
    const start = config.offsets[column];
    const symbols = this.symbols.orl.slice(start, start + count);
    return { symbols, frames: symbols.map((_, i) => Number(!!this.symbols.gsb?.includes(start + i))) };
  }

  /** 缺开头时只计算可见区间。首把若已在连消中，缺少原消除位置，只能按可见新符号的长度切分。 */
  fragment(sid: string, psid: string, balance: number, previous: State | undefined, lengths: number[] | undefined, gm: number) {
    const st = previous?.nst ?? (lengths ? config.freeCascade : config.free);
    const board = this.board(st, noRandom, previous);
    if (!previous && lengths) {
      board.gsb = this.symbols.gsb ?? [];
      for (const [c, count] of lengths.entries()) {
        const { symbols, frames } = this.genSymbol(st, c, count);
        board.rns.push({ Value: symbols });
        board.ngs.push({ Value: frames });
      }
    }
    return this.outcome(request, board, sid, psid, balance, st, previous?.ngm ?? gm, previous);
  }

  /** 缺页片段没有初始免费余额。按后续可见整盘确认是否还有免费旋转，转移规则复用正式逻辑。 */
  finishFragment(state: State, remaining: number, bt: number) {
    this.advance(state, remaining);
    return this.genRecord(state, bt);
  }
}

/** 缺失的累计起点不参与比较，改核对相邻增量和校验串中的相对把序；不把这些值传给开奖。 */
function relative(row: Row, previous: Row | undefined, leadingDrop: boolean) {
  const { aw, ssaw, cwc, fs, fstc, hashr, ...gd } = row.gd;
  const prior = previous?.gd;
  const steps: Record<number, number> = {};
  if (prior) {
    for (const key of new Set([...Object.keys(fstc!), ...Object.keys(prior.fstc!)])) {
      const delta = (fstc![+key] ?? 0) - (prior.fstc![+key] ?? 0);
      if (delta) steps[+key] = delta;
    }
  }
  const [, body] = hashr.split(":");
  return {
    ...row,
    gd: {
      ...gd, fstc: steps,
      hashr: [0, body],
      aw: prior ? Math.round((aw - prior.aw) * 100) : undefined,
      ssaw: leadingDrop ? (prior ? Math.round((ssaw - prior.ssaw) * 100) : undefined) : ssaw,
      cwc: leadingDrop && cwc ? (prior ? cwc - prior.cwc : 1) : cwc,
      fs: {
        s: fs!.s, as: fs!.as,
        ts: prior ? fs!.ts - prior.fs!.ts : undefined,
        aw: prior ? Math.round((fs!.aw - prior.fs!.aw) * 100) : undefined,
      },
    },
  };
}

/** 从免费阶段中段开始的截页只比较相对累计。若首盘是补位，独立计算每个合法起始倍率的完整路径。 */
function replayFragment({ tid, bd }: Group, label: string) {
  const lengths = bd[0].gd.rns?.map((r) => r.length);
  // 缺头时首个免费旋转可能已经掉落多次；直到下一次整盘才恢复 ssaw 和连赢的绝对基线。
  const freshIndex = bd.findIndex(row => !row.gd.rns);
  const firstFresh = freshIndex < 0 ? bd.length : freshIndex;
  const expected = bd.map((row, i) => {
    const { fs, fstc, hashr } = row.gd;
    const id = `${label} sid=${row.tid}`;
    assert.ok(fs && fstc, id);
    assertSameFields(fs, { s: 0, ts: 0, as: 0, aw: 0 }, `${id}.gd.fs`);
    assert.equal(fs.ts - fs.s, fstc[config.free], id);
    assert.equal(Number(hashr.split(":")[0]), Object.values(fstc).reduce((n, v) => n + v, 0), id);
    if (i && i < firstFresh) {
      const previous = bd[i - 1].gd;
      assert.equal(Math.round((row.gd.ssaw - previous.ssaw) * 100), Math.round(row.twla * 100), id);
      assert.equal(row.gd.cwc, row.twla ? previous.cwc + 1 : 0, id);
    }
    return relative(row, bd[i - 1], i < firstFresh);
  });
  const candidates = [];
  for (let gm: number = lengths ? config.freeMultiplier * 2 : config.freeMultiplier;
       gm <= config.maxMultiplier; gm *= 2) {
    let previous: State | undefined;
    let balance = Math.round(bd[0].gd.blb * 100), payout = 0;
    let fresh = bd.filter((r) => !r.gd.rns).length;
    const rows = bd.map(({ tid: sid, gd, bt }, i) => {
      const logic = new LogicTest(gd);
      const result = logic.fragment(sid, tid, balance, previous, i ? undefined : lengths, gm);
      const { state, change } = result;
      if (!gd.rns) fresh--;
      const row = logic.finishFragment(state, fresh, bt);
      assertSameFields(row.gd, gd, `${label} sid=${sid}.gd`);
      previous = state;
      payout += result.payout;
      balance += result.payout;
      return { row, change };
    });
    // 这些末段均有结尾。由末尾剩余零次逆向累计正式逻辑算出的次数变化。
    let left = 0;
    let total = rows.reduce((sum, entry) => sum + entry.change.ts, 0);
    for (let i = rows.length - 1; i >= 0; i--) {
      const { row, change } = rows[i];
      row.gd.fs = { ...change, s: left, aw: row.gd.aw, ts: total };
      total -= change.ts;
      left -= change.s;
    }
    const actual = rows.map(({ row }, i) => relative(row, rows[i - 1]?.row, i < firstFresh));
    candidates.push({ actual, payout, previous: previous! });
    if (!lengths) break;
  }
  const matches = candidates.filter(({ actual }) => isDeepStrictEqual(actual, expected));
  const result = matches[0] ?? candidates[0];
  for (const [i, row] of result.actual.entries()) assertExact(row, expected[i], `${label} sid=${bd[i].tid}`);
  assert.equal(matches.length, 1, label);
  return result;
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^135-.*\.json$/.test(name));
assert.ok(files.length > 0);
const store = new MemoryStore();
const game = new Logic();
let spins = 0, paid = 0, fragments = 0, partialRows = 0, missingTail = 0;
const unique = new Set<string>();
for (const name of files) {
  const { groups, counts }: { groups: Group[]; counts: { groups: number; bets: number } } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  const ids = new Set<string>();
  let gap = false;
  for (const { bd, ...group } of groups.reverse()) {
    const label = `${name} psid=${group.tid}`;
    for (const { gd, tid } of bd) {
      const id = `${label} sid=${tid}`;
      assert.equal(gd.sid, tid, id);
      assert.equal(gd.psid, group.tid, id);
      assert.ok(!ids.has(tid), id);
      ids.add(tid);
      unique.add(tid);
    }
    const fragment = bd[0].tid !== group.tid;
    let debit = 0, payout = 0, ge: number[], last: State;
    if (fragment) {
      const suffix = replayFragment({ ...group, bd }, label);
      payout = suffix.payout;
      last = suffix.previous;
      ge = [1, 2, 11];
      assert.ok(group.bt < bd[0].bt, label);
      fragments++;
      partialRows += bd.length;
    } else {
      let previous: State = await store.locked(name, async (raw) => raw
        ? Spin.fromBinary(Buffer.from(raw, "base64"))
        : game.gameInfo(gap ? Math.round(bd[0].gd.blb * 100) : 10_000_000));
      let first: State | undefined;
      for (const row of bd) {
        const { tid, gd, bt } = row;
        const id = `${label} sid=${tid}`;
        const logic = new LogicTest(gd);
        const accepted = logic.accept({ ...request, id: previous.sid }, previous);
        const result = accepted.draw(tid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
        const { state } = result;
        assertExact(logic.genRecord(state, bt), row, id);
        assert.equal(accepted.debit, Math.round(row.tba * 100), id);
        assert.equal(result.payout - accepted.debit, Math.round(row.twla * 100), id);
        first ??= state;
        previous = state;
        debit += accepted.debit;
        payout += result.payout;
        if (accepted.debit) paid++;
      }
      ge = game.events(first!, bd.length);
      last = previous;
      assert.equal(Math.round(last.aw * 100), payout, label);
    }
    assertExact({
      tid: last.psid, gid: config.id, cc: "PGC", gtba: debit / 100, gtwa: payout / 100,
      gtwla: (payout - debit) / 100, ge, bt: fragment ? group.bt : bd[0].bt, mgcc: 0, fscc: 0,
    }, group, label);
    gap = !game.complete(last);
    if (gap) missingTail++;
    await store.locked(name, (_, save) => save(gap ? null : Buffer.from(Spin.toBinary(last)).toString("base64")));
    spins += bd.length;
  }
  assertExact({ groups: groups.length, bets: ids.size }, counts, name);
}
await store.close();

const initial = game.gameInfo(10_000_000);
const maximum = (n: number) => n - 1;
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const input = { ...request, cs: coin / 100, ml };
    let id = 0;
    const plan = generateRound(game, input, initial, 10_000_000, 0, () => String(++id), maximum);
    assert.equal(plan.debit, coin * ml * 20);
    assert.equal(plan.spins[0].state.snww[9], 3600);
    assert.equal(plan.spins[0].payout, 3600 * 5 * coin * ml);
    assert.equal(plan.spins[0].payout + plan.reserve, plan.debit * 5000);
    const last = plan.spins.at(-1)!.state;
    assert.ok(last.imw && game.complete(last));
    assert.equal(last.bl, (10_000_000 - plan.debit + plan.debit * 5000) / 100);
  }
}
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
  assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(game, request, initial, 1199, 0, () => "1", noRandom), /INSUFFICIENT_BALANCE/);
const scatter = new LogicTest({ orl: [1,2,2,1,3,3,3,1,4,4,4,4,1,5,5,5,5,6,6,6,6,7,7,7], gsb: null });
const start = scatter.accept(request, initial);
const trigger = start.draw("1", 0, noRandom).state;
assert.deepStrictEqual(start.draw("1", 0, noRandom).state, trigger);
assert.equal(trigger.fs?.s, 12);
assert.throws(() => game.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => game.accept({ ...request, id: "1", ml: 1 }, trigger), /FREE_STAKE_LOCKED/);
const next = scatter.accept({ ...request, id: "1" }, trigger);
assert.equal(next.debit, 0);
const free = next.draw("2", 0, noRandom).state;
assert.deepStrictEqual(free.fs, { s: 23, ts: 24, as: 12, aw: 0 });
assert.equal(free.psid, "1");
assert.equal(free.gm, 8);
assert.deepStrictEqual(game.genRecord(Spin.fromBinary(Spin.toBinary(free)), 0), game.genRecord(free, 0));

// 仅前三轴顶格重复命中，验证连续翻倍到 1024 后保持，并且续转不能修改投注。
const chain = new LogicTest({ orl: [9,2,2,9,3,3,3,9,4,4,4,4,5,5,5,5,5,6,6,6,6,7,7,7], gsb: null });
let previous = initial;
for (let i = 0; i < 13; i++) {
  const accepted = chain.accept({ ...request, id: previous.sid }, previous);
  assert.equal(accepted.debit, i ? 0 : 1200);
  previous = accepted.draw(String(i + 1), Math.round(previous.bl * 100) - accepted.debit, noRandom).state;
  if (!i) assert.throws(() => chain.accept({ ...request, id: "1", cs: 0.1 }, previous), /FREE_STAKE_LOCKED/);
}
assert.equal(previous.gm, 1024);
assert.equal(previous.ngm, 1024);
assert.equal(previous.tw, 614.4);
console.log({ files: files.length, spins, unique: unique.size, paid, fragments, partialRows, missingTail });
