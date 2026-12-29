import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import type { SlotRecord } from "../../rpc/types";
import { MiddleReelStickyWildBetRequest, SlotCommonResponse } from "../../proto/106";
import { config } from "./config";
import { advanceFree, grade, Logic, nextStage, type State } from "./logic";
import { hashResult, tumble, type Board } from "./utils";

const request = MiddleReelStickyWildBetRequest.create({ id: "0", pf: 2, wk: "0_C", btt: 2, cs: 0.3, ml: 2 });
const noRandom = (): never => assert.fail("样本外抽取");
type CaptureData = Pick<State, "orl" | "st" | "nst" | "aw" | "ssaw" | "cwc" | "hashr" | "tw" |
  "ctw" | "np" | "gwt" | "blb" | "blab" | "bl" | "sid" | "psid"> & {
  ebb: State["ebb"] | null;
  fstc: State["fstc"] | null;
  ssi: State["ssi"] | null;
  fs: NonNullable<State["fs"]> | null;
  rs: (Omit<NonNullable<State["rs"]>, "rns"> & { rns: number[][] }) | null;
};
type Detail = SlotRecord["bd"][number] & { gd: CaptureData };
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };

class LogicTest extends Logic {
  private readonly symbols: number[];
  private readonly blocks: State["ebb"];
  private readonly faces: number[];

  /** 只保存原始格、初始大块和夺宝符号上的随机面值，不接收判奖后盘面或免费进度。 */
  constructor(symbols: number[], blocks: State["ebb"], faces: number[]) {
    super();
    this.symbols = symbols;
    this.blocks = blocks;
    this.faces = faces;
  }

  /** 续转只读取正式下落算法指定的补位和换符格，保留格、位移和变框由前驱决定。 */
  protected override genSymbol(previous?: State): Board {
    const face = (pos: number) => {
      const value = this.faces[pos];
      assert.ok(Number.isInteger(value) && value >= 0 && value <= 3, `夺宝面值 ${pos}`);
      return value;
    };
    if (previous && (previous.nst === config.cascade || previous.nst === config.freeCascade)) {
      return { ...tumble(previous, i => this.symbols[i]), face };
    }
    return { orl: this.symbols, ebb: this.blocks, face };
  }

  /** 缺头时仍以正式盘面判奖，若片段内出现了触发盘，后续免费进度可完整重算。 */
  fragment(st: number, previous?: State) {
    const result = this.outcome(request, st, this.genSymbol(previous));
    const { state, raw, added } = result;
    let payout: number | undefined = raw;
    if (st === config.free || st === config.freeCascade) {
      if (previous?.fs) {
        const advanced = advanceFree(previous.fs, st, raw, added);
        state.fs = advanced.fs;
        payout = advanced.payout;
      } else if (raw) payout = undefined;
    }
    state.nst = nextStage(st, raw, state.fs?.s ?? 0);
    return { ...result, payout };
  }
}

/** 夺宝随机面值按符号位置单独读取；续转的块信息不作为输入。 */
function fromSymbols(gd: Detail["gd"], drop: boolean) {
  const faces: number[] = [];
  for (const [pos, face] of Object.entries(gd.ssi ?? {})) faces[+pos] = face;
  return new LogicTest(gd.orl, drop ? {} : gd.ebb ?? {}, faces);
}

/** 片段缺失的首把下落来源、整局累计和倍率不能作为开奖输入，仅对缺口两侧做一致性校验。 */
function replayFragment(group: Group, name: string) {
  let previous: State | undefined;
  let credited = 0;
  for (const [index, record] of group.bd.entries()) {
    const { gd, tid, bl, tba, twla, bt } = record;
    const label = `${name} sid=${tid}`;
    const before = group.bd[index - 1]?.gd;
    const st = previous?.nst ?? gd.st;
    const drop = st === config.cascade || st === config.freeCascade;
    const logic = fromSymbols(gd, !!previous && drop);
    const { state, raw, added, payout, bet, debit } = logic.fragment(st, previous);
    assert.equal(debit, 0, label);
    const { rs, fs, nst, aw, ssaw, cwc, fstc, hashr, tw, ctw, np, gwt, blb, blab, bl: balance,
      sid, psid, ...expected } = gd;
    const replay = logic.genRecord(state, bt);
    assertSameFields(replay, record, label);
    assertSameFields(replay.gd, gd, `${label}.gd`);
    const { rs: actualRs, fs: actualFs, nst: _next, aw: _aw, ssaw: _sum, cwc: _wins, fstc: _turns,
      hashr: _hash, tw: _tw, ctw: _ctw, np: _np, gwt: _grade, blb: _blb, blab: _blab, bl: _bl,
      sid: _sid, psid: _psid, ...actual } = replay.gd;
    assertExact(actual, expected, label);
    assertExact([sid, psid, tba, blab, balance, twla, np, ctw],
      [tid, group.tid, 0, blb, bl, tw, tw, tw], label);
    const delta = Math.round(bl * 100) - Math.round(blb * 100);
    assert.equal(delta / 100, tw, label);
    if (payout !== undefined) assert.equal(delta, payout, label);
    if (before) {
      assert.equal(blb, before.bl, label);
      assert.equal(Math.round(aw * 100) - Math.round(before.aw * 100), delta, label);
      assertExact(fstc, { ...before.fstc, [st]: (before.fstc?.[st] ?? 0) + 1 }, label);
      if (drop) {
        assert.ok(rs && actualRs, label);
        const { rc, ...moves } = rs;
        const { rc: _depth, ...computed } = actualRs;
        assertExact(computed, moves, label);
        assert.equal(rc, (before.rs?.rc ?? 0) + 1, label);
      }
    }
    if (!drop) assert.equal(rs, null, label);
    if (drop && !before) {
      assert.ok(rs, label);
      for (const [col, fresh] of rs.rns.entries()) {
        assertExact(fresh, state.orl.slice(col * 6, col * 6 + fresh.length), label);
      }
      for (const [key, move] of Object.entries(rs.espt)) {
        assertExact(move.np, state.esb[+key].Value, label);
      }
    }
    if (!drop || before) {
      assert.equal(Math.round(ssaw * 100), (drop ? Math.round(before.ssaw * 100) : 0) + delta, label);
    }
    assert.equal(cwc, raw ? (rs?.rc ?? 0) + 1 : 0, label);
    const turn = Object.values(fstc ?? {}).reduce((n, v) => n + v, 0);
    assert.equal(hashr, hashResult(turn, state, bet, delta), label);
    assert.equal(gwt, grade(delta, bet), label);
    if (actualFs || st < config.free) {
      assertExact(actualFs, fs, label);
      assert.equal(state.nst, nst, label);
    } else {
      // 缺少触发盘时未知初始次数和增量。断言面额、钱包与相邻记录守恒，绝不带入下一把。
      assert.ok(fs, label);
      assert.equal(fs.as, added, label);
      assert.equal(delta, raw * fs.m, label);
      assert.equal(fs.nm - fs.m, raw ? fs.mi : 0, label);
      if (raw) assert.equal(fs.lwa, raw / 100, label);
      if (before?.fs) {
        assertExact([fs.m, fs.mi, fs.ts - before.fs.ts, fs.s - before.fs.s,
          Math.round(fs.aw * 100) - Math.round(before.fs.aw * 100)],
          [before.fs.nm, before.fs.mi, added, added - Number(st === config.free), delta], label);
        if (!raw) assert.equal(fs.lwa, before.fs.lwa, label);
      }
      if (!raw) state.nst = index + 1 < group.bd.length ? config.free : config.base;
      assert.equal(state.nst, nst, label);
      assert.equal(nst === config.base, !fs.s && !raw, label);
    }
    credited += delta;
    previous = state;
  }
  return credited;
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter(name => /^106-.*\.json$/.test(name)).sort();
assert.ok(files.length);
const ids = new Set<string>();
const game = new Logic();
const store = new MemoryStore();
let full = 0, fragments = 0, truncated = 0, branches = 0, paid = 0, free = 0;
for (const name of files) {
  const { groups }: { groups: Group[] } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  let previous: State | undefined = game.gameInfo(10_000_000);
  for (const group of groups.reverse()) {
    const label = `${name} sid=${group.bd[0].tid}`;
    for (const { tid, gd } of group.bd) {
      assert.ok(!ids.has(tid), `${name} sid=${tid}`);
      ids.add(tid);
      assert.equal(gd.psid, group.tid, `${name} sid=${tid}`);
    }
    let debit = 0, payout = 0;
    let events: number[];
    if (group.bd[0].tid !== group.tid) {
      fragments += group.bd.length;
      payout = replayFragment(group, name);
      events = group.bd.some(r => r.gd.st === config.free) ? [1, 2, 11] : [1, 11];
      previous = undefined;
    } else {
      paid++;
      assert.equal(group.bt, group.bd[0].bt, label);
      previous ??= game.gameInfo(Math.round(group.bd[0].gd.blb * 100));
      const turns: State[] = [];
      for (const record of group.bd) {
        const { gd, tid, bt } = record;
        const context = `${name} sid=${tid}`;
        // 抓包中有并发续转：两条记录的起始余额和序号相同，均从同一前驱重算。
        const last = turns.at(-1);
        if (last && gd.blb !== last.bl && gd.blb === last.blb && gd.st === last.st) {
          assert.ok(turns.length >= 2 && last.st !== config.base, context);
          assert.equal(gd.hashr.split(":")[0], last.hashr.split(":")[0], context);
          previous = turns[turns.length - 2];
          branches++;
        }
        const logic = fromSymbols(gd, previous.nst === config.cascade || previous.nst === config.freeCascade);
        const accepted = logic.accept({ ...request, id: previous.sid }, previous);
        const result = accepted.draw(tid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
        assertExact(logic.genRecord(result.state, bt), record, context);
        debit += accepted.debit;
        payout += result.payout;
        previous = result.state;
        turns.push(previous);
        full++;
        if (previous.st === config.free) free++;
      }
      events = game.events(turns[0], turns.length);
      if (!game.complete(previous)) {
        previous = undefined;
        truncated++;
      }
    }
    const { bd, bt, tid, ...totals } = group;
    assertExact({ gid: config.id, cc: "PGC", ge: events, mgcc: 0, fscc: 0,
      gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100 }, totals, label);
    const checkpoint = previous ? Buffer.from(SlotCommonResponse.toBinary(previous)).toString("base64") : null;
    await store.locked(name, (_, save) => save(checkpoint));
    previous = await store.locked(name, async raw => raw
      ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64")) : undefined);
  }
}
await store.close();

const initial = game.gameInfo(100_000);
for (const cents of config.coinCents) {
  for (const ml of config.levels) {
    const spin = game.accept({ ...request, cs: cents / 100, ml }, initial);
    assert.equal(spin.debit, cents * ml * 20);
    const { state, payout } = spin.draw("1", 0, n => n - 1);
    assert.equal(state.nowpr[0], 6);
    assert.equal(state.snww[12], state.now);
    assert.equal(payout, state.now * 4 * cents * ml);
    assert.equal(state.nst, config.cascade);
    assert.equal(state.gwt, 4);
  }
}
for (const bad of [{ cs: 0 }, { cs: NaN }, { cs: 0.300001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
  assert.throws(() => game.accept({ ...request, ...bad }, initial), /INVALID_STAKE/);
}
// 固定盘覆盖四夺宝、最后一次免费中奖、银框换金、金框爆开、百搭拆分和加转。
const blank = Array.from({ length: 36 }, (_, i) => 2 + Math.floor(i / 6));
const trigger = blank.slice();
for (const i of [0, 6, 12, 18]) trigger[i] = 1;
const start = new LogicTest(trigger, {}, new Array<number>(36).fill(0));
const triggered = start.accept(request, initial).draw("1", 10000, noRandom).state;
assert.equal(triggered.fs?.mi, 5);
assert.equal(triggered.fs?.s, 5);
assert.throws(() => game.accept(request, triggered), /STALE_SPIN/);
assert.throws(() => game.accept({ ...request, id: "1", ml: 1 }, triggered), /FREE_STAKE_LOCKED/);
let prior = triggered;
for (let i = 2; i <= 5; i++) {
  prior = new LogicTest(blank, {}, []).accept({ ...request, id: prior.sid }, prior).draw(String(i), 10000, noRandom).state;
}
const hit = blank.slice();
hit[6] = hit[7] = hit[12] = 2;
hit[35] = 1;
const silver = new LogicTest(hit, { 1: { fp: 6, lp: 7, bt: 1, ls: 2 } }, []);
const accepted = silver.accept({ ...request, id: prior.sid }, prior);
assert.equal(accepted.debit, 0);
const last = accepted.draw("6", 10000, noRandom).state;
assert.equal(last.fs?.s, 0);
assert.equal(last.fs?.nm, 6);
assert.equal(last.snww[2], 6);
assert.equal(last.nst, config.freeCascade);
assert.equal(last.eb[1].ls, 1);
assert.throws(() => game.accept({ ...request, id: "6", cs: 0.1 }, last), /FREE_STAKE_LOCKED/);
const gold = silver.accept({ ...request, id: "6" }, last).draw("7", Math.round(last.bl * 100), noRandom).state;
assert.deepStrictEqual(gold.rl.slice(6, 8), [0, 0]);
assert.equal(gold.tw, last.tw * 6);
const wild = silver.accept({ ...request, id: "7" }, gold).draw("8", Math.round(gold.bl * 100), noRandom).state;
assert.equal(wild.snww[2], 12);
assert.equal(wild.rs?.bweb[1].ls, 0);
const end = new LogicTest(blank, {}, []).accept({ ...request, id: "8" }, wild)
  .draw("9", Math.round(wild.bl * 100), noRandom).state;
assert.equal(end.fs?.as, 1);
assert.equal(end.fs?.s, 1);
assert.equal(end.psid, "1");
assert.equal(end.nst, config.free);
for (const s of [triggered, last, gold, wild, end]) {
  const decoded = SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(s));
  assert.deepStrictEqual(game.genRecord(decoded, 0), game.genRecord(s, 0));
}

/** 固定种子重放整局，覆盖服务端预生成、预留奖金和重连。 */
function plan(seed: number) {
  let id = 0;
  return generateRound(game, request, initial, 100_000, 123, () => String(++id), n => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed * n / 2 ** 32);
  });
}
for (let seed = 1; seed <= 32; seed++) {
  const round = plan(seed);
  assert.deepStrictEqual(round, plan(seed));
  const final = round.spins.at(-1)!.state;
  assert.ok(game.complete(final));
  assert.equal(Math.round(final.bl * 100), 100_000 - round.debit + round.spins[0].payout + round.reserve);
  assert.equal(game.gameInfo(5000, final).ci?.bl, 50);
}
assert.equal(full + fragments, ids.size);
console.log({ files: files.length, spins: ids.size, full, fragments, paid, free, truncated, branches });
