import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { generateRound } from "../../core/round";
import { SlotCommonResponse, SpeedWinnerBetRequest } from "../../proto/127";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";
import type { State, Tile } from "./utils";

const request = SpeedWinnerBetRequest.create({ id: "0", btt: 2, pf: 2, wk: "0_C", cs: 0.3, ml: 2 });
const noRandom = (): never => assert.fail("未记录的随机抽取");
type Board = Pick<State, "orl" | "trl"> & {
  esb: Record<string, number[]> | null;
  md: number[][] | null;
  tmd: number[][] | null;
};
// 历史 JSON 解包列表且空值为 null；未单独访问的键也随整条记录参与严格比较。
type Detail = Board & Pick<State, "sid" | "psid" | "st" | "nst" | "ge" | "bl" | "blb" | "blab" |
  "aw" | "hashr" | "acw" | "tgm" | "tw" | "np" | "ctw" | "cwc" | "gwt"> & {
  fstc: State["fstc"] | null;
  fs: NonNullable<State["fs"]> | null;
  rs: { espt: NonNullable<State["rs"]>["espt"]; rns: number[][]; trns: number[]; rnebk: null } | null;
};
type Row = SlotRecord["bd"][number] & { gd: Detail };
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };

/** 历史展示金额转整数分，仅供断言和钱包基线使用。 */
function cents(amount: number) {
  return Math.round(amount * 100);
}

class LogicTest extends Logic {
  private readonly board: Board;
  private readonly missingHead: boolean;

  /** 只持有停轴信息。缺页直接从连消开始时，大图案沿用原盘的非连续编号。 */
  constructor({ orl, trl, esb, md, tmd }: Board, missingHead = false) {
    super();
    this.board = { orl, trl, esb, md, tmd };
    this.missingHead = missingHead;
  }

  /** 仅注入空位的图案。2 是一组不同票面的符号，主盘和顶轴分别取图，不读取总倍数 tgm。 */
  protected override genSymbol(_free: boolean, gaps?: number[]) {
    const { orl, trl, esb, md, tmd } = this.board;
    const blocks = new Map<number, { height: number; id: number }>();
    if (!gaps) for (const [key, block] of Object.entries(esb ?? {})) {
      blocks.set(block[0], { height: block.length, id: Number(key) });
    }
    const reels: Tile[][] = [];
    for (let col = 0; col < 6; col++) {
      const reel: Tile[] = [];
      const end = col * 5 + (gaps?.[col] ?? 5);
      for (let p = col * 5; p < end;) {
        const block = blocks.get(p);
        const height = block?.height ?? 1;
        const tile: Tile = { symbol: orl[p], height };
        if (this.missingHead && block) tile.blockId = block.id;
        if (tile.symbol === config.multiplier) tile.face = md?.find(([pos]) => pos === p)?.[1];
        reel.push(tile);
        p += height;
      }
      reels.push(reel);
    }
    const top: Tile[] = [];
    for (let p = 4 - (gaps?.[6] ?? 4); p < 4; p++) {
      top.push({ symbol: trl[p], height: 1, face: tmd?.find(([pos]) => pos === p)?.[1] });
    }
    reels.push(top);
    return reels;
  }

  /** 缺首把时只求可见区间的增量，上一张重建盘仍然负责消除和补落。 */
  fragment(st: number, prior: State | undefined, more: boolean) {
    const result = this.outcome(request, st, noRandom, prior);
    const { state, win, free, award } = result;
    // 这些缺首页的组均包含末把；有后续记录时未结束，没有则不补造免费次数。
    this.nextState(state, free, win, award > 0 || (free && more));
    return result;
  }

  /** 缺失前缀导致派彩未知时，独立核对这次余额变动对应的展示等级。 */
  checkLevel(change: number, state: State, gd: Detail, label: string) {
    assert.equal(gd.gwt, this.winType(change, cents(state.tbb)), label);
  }
}

/** 缺首段时单独核对轮次、倍数和到账值，盘面、中奖坐标与投注文本仍完整对拍。 */
function checkHash(gd: Row["gd"], state: State, change: number, label: string) {
  const turn = Object.values(gd.fstc!).reduce((a, b) => a + b, 0);
  const amount = change ? (change / 100).toFixed(change % 10 ? 2 : 1) : "0";
  assert.ok(gd.hashr.startsWith(`${turn}:`) && gd.hashr.endsWith(`MG#${amount}#`), label);
  for (const match of gd.hashr.matchAll(/#MT#(\d+)#/g)) assert.equal(match[1], String(gd.tgm || 1), label);
  const body = (hash: string) => hash.slice(hash.indexOf(":")).replace(/MT#\d+#/g, "MT#").replace(/MG#[\d.]+#$/, "MG#");
  assert.equal(body(gd.hashr), body(state.hashr), label);
}

/** 截断页不倒推起始状态。分开核对独立盘面、累计字段的可见增量，以及钱包和历史的金额关系。 */
function replayTail(group: Group, file: string, before: State) {
  const { bd, tid } = group;
  let st = bd[0].gd.st;
  let prior: State | undefined;
  let payout = 0;
  const events = new Set<number>();
  let missingChain = st === config.cascade || st === config.freeCascade;
  const missingMultiplier = st !== config.cascade;
  const deltas: number[] = [];
  const opening = cents(before.bl) - new Logic().accept({ ...request, id: before.sid }, before).debit;
  for (const [i, row] of bd.entries()) {
    const { gd } = row;
    const label = `${file} sid=${row.tid}`;
    const prev = bd[i - 1]?.gd;
    const logic = new LogicTest(gd, !prior && missingChain);
    const result = logic.fragment(st, prior, i + 1 < bd.length);
    const { state, win, award, used, free } = result;
    const change = cents(row.bl) - cents(gd.blb);
    state.sid = row.tid;
    state.psid = tid;
    const record = logic.genRecord(state, row.bt);
    assertSameFields(record, row, label);
    assertSameFields(record.gd, gd, `${label}.gd`);
    const { gd: actual, bl: _balance, twla: _net, ...header } = record;
    const { gd: _gd, bl: _bl, twla: _twla, ...expectedHeader } = row;
    assertExact(header, expectedHeader, label);
    assert.ok(gd.fstc && gd.fstc[st] > 0, label);
    if (!prev) for (const [stage, count] of Object.entries(gd.fstc)) {
      assert.ok([config.cascade, config.free, config.freeCascade].some(s => String(s) === stage), label);
      assert.ok(Number.isSafeInteger(count) && count > 0, label);
    }
    // 首张若是补落盘，缺失前盘，无法确定之前哪些大块移动过；仍核对新增格与盘面一致。
    if (!prior && missingChain) {
      assert.ok(gd.rs, label);
      assertExact(Object.keys(gd.rs).sort(), ["espt", "rnebk", "rns", "trns"], `${label}.gd.rs`);
      assert.equal(gd.rs.rns.length, 6, label);
      for (const [key, move] of Object.entries(gd.rs.espt)) {
        assertExact(Object.keys(move).sort(), ["np", "op"], `${label}.gd.rs.espt.${key}`);
        assertExact(state.esb[+key].Value, move.np, `${label}.gd.rs.espt.${key}.np`);
        assert.equal(move.op.length, move.np.length, label);
      }
      for (const [col, rns] of gd.rs.rns.entries()) {
        assert.deepStrictEqual(state.rl.slice(col * 5, col * 5 + rns.length), rns, label);
      }
      assert.deepStrictEqual(state.trl.slice(4 - gd.rs.trns.length), gd.rs.trns, label);
      assert.equal(gd.rs.rnebk, null, label);
    } else assertExact(actual.rs, gd.rs, `${label}.gd.rs`);
    // 缺首的累计奖和倍率会影响余额及实付；这些字段在下方逐项按钱包和相邻差额核对。
    const { bl: _after, blb: _blb, blab: _blab, aw: _aw, fs: _fs, fstc: _fstc, hashr: _hash, rs: _rs,
      acw: _acw, tgm: _tgm, tw: _tw, np: _np, ctw: _ctw, cwc: _cwc, gwt: _gwt, ...computed } = actual;
    const { bl, blb, blab, aw, fs, fstc, hashr, rs, acw, tgm, tw, np, ctw, cwc, gwt, ...fields } = gd;
    assertExact(computed, fields, `${label}.gd`);
    events.add(state.ge[0]);
    assert.equal(gd.psid, tid, label);
    assert.equal(gd.sid, row.tid, label);
    assert.equal(row.tba, result.debit / 100, label);
    assert.equal(row.twla, change / 100, label);
    assert.ok(Number.isFinite(blb) && Number.isFinite(acw) && Number.isFinite(ctw) && Number.isSafeInteger(tgm), label);
    assert.equal(row.bl, (cents(blb) + change) / 100, label);
    assert.equal(bl, row.bl, label);
    assert.equal(blab, blb, label);
    assert.equal(np, change / 100, label);
    assert.equal(tw, change / 100, label);
    assert.equal(aw, (cents(row.bl) - opening) / 100, label);
    logic.checkLevel(change, state, gd, label);
    assert.equal(cwc, Number(change > 0), label);
    if (prev && prior) {
      assert.equal(gd.blb, prev.bl, label);
      assert.deepStrictEqual(gd.fstc, { ...prev.fstc, [st]: (prev.fstc?.[st] ?? 0) + 1 }, label);
      assert.equal(gd.tgm - prev.tgm, state.tgm - prior.tgm, label);
    }
    if (!missingMultiplier || (!i && gd.fstc?.[config.free] === 1)) assert.equal(gd.tgm, state.tgm, label);
    if (!missingChain) assert.equal(gd.acw, state.acw, label);
    else if (prev) assert.equal(cents(gd.acw) - cents(prev.acw), win, label);
    if (win) assert.equal(gd.ctw, state.ctw, label);
    else {
      assert.equal(cents(gd.ctw) + cents(gd.acw), change, label);
      if (gd.acw) assert.equal(change / cents(gd.acw), gd.tgm || 1, label);
    }
    if (win || (!missingChain && (!missingMultiplier || !state.acw))) assert.equal(change, result.payout, label);
    if (free) {
      assert.ok(gd.fs, label);
      assertExact(Object.keys(gd.fs).sort(), ["as", "aw", "s", "ts"], `${label}.gd.fs`);
      assert.ok(Number.isFinite(gd.fs.aw) && Number.isSafeInteger(gd.fs.ts), label);
      assert.equal(gd.fs.as, award, label);
      assert.equal(gd.fs.ts - gd.fs.s, gd.fstc?.[config.free], label);
      if (prev?.fs) {
        assert.equal(gd.fs.ts - prev.fs.ts, award, label);
        assert.equal(cents(gd.fs.aw) - cents(prev.fs.aw), change, label);
      } else if (gd.fstc?.[config.free] === 1) {
        assert.equal(cents(gd.fs.aw), change, label);
      }
    } else {
      assert.deepStrictEqual(gd.fs, award ? { ts: award, s: award, as: 0, aw: 0 } : null, label);
    }
    deltas.push(used - award);
    checkHash(gd, state, change, label);
    payout += change;
    if (!win) missingChain = false;
    prior = state;
    st = state.nst;
  }
  let remaining = 0;
  for (let i = bd.length - 1; i >= 0; i--) {
    const { gd } = bd[i];
    if (gd.fs) assert.equal(gd.fs.s, remaining, `${file} sid=${gd.sid}`);
    remaining += deltas[i];
  }
  return { payout, ge: [...events].sort().concat(11) };
}
const store = new MemoryStore();
const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^127-.*\.json$/.test(name)).sort();
assert.ok(files.length > 0);
const ids = new Set<string>();
const game = new Logic();
let paid = 0, free = 0, cascades = 0, missingHeads = 0, missingEnds = 0, partial = 0;
for (const file of files) {
  const { groups, counts }: { groups: Group[]; counts: { groups: number; bets: number } } =
    JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  const start = ids.size;
  let gap = false;
  let tailBalance: number | undefined;
  for (const group of groups.reverse()) {
    const { bd, bt, ...summary } = group;
    const label = `${file} sid=${bd[0].tid}`;
    for (const { tid, gd } of bd) {
      assert.ok(!ids.has(tid), `${file} sid=${tid}`);
      ids.add(tid);
      if (gd.st === config.free) free++;
      if (gd.rs) cascades++;
    }
    const previous = await store.locked(file, async (raw) =>
      raw ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64")) : undefined);
    let debit = 0, payout = 0;
    let head: State | undefined, last: State | undefined;
    let ge: number[];
    if (bd[0].tid !== group.tid) {
      assert.ok(previous, label);
      assert.ok(Number.isSafeInteger(bt) && bt < bd[0].bt, label);
      ({ payout, ge } = replayTail(group, file, previous));
      tailBalance = bd.at(-1)!.bl;
      partial += bd.length;
      missingHeads++;
    } else {
      assert.equal(bt, bd[0].bt, label);
      if (tailBalance !== undefined) assert.equal(bd[0].gd.blb, tailBalance, label);
      tailBalance = undefined;
      let current: State = previous ?? game.gameInfo(gap ? cents(bd[0].gd.blb) : 10_000_000);
      for (const row of bd) {
        const logic = new LogicTest(row.gd);
        const accepted = logic.accept({ ...request, id: current.sid }, current);
        const result = accepted.draw(row.tid, cents(current.bl) - accepted.debit, noRandom);
        const spinLabel = `${file} sid=${row.tid}`;
        assertExact(logic.genRecord(result.state, row.bt), row, spinLabel);
        assert.equal(result.state.psid, group.tid, spinLabel);
        assert.equal(accepted.debit, cents(row.tba), spinLabel);
        assert.equal(result.payout - accepted.debit, cents(row.twla), spinLabel);
        current = result.state;
        head ??= current;
        debit += accepted.debit;
        payout += result.payout;
        if (accepted.debit) paid++;
      }
      ge = game.events(head!, bd.length);
      if (game.complete(current)) last = current;
      else missingEnds++;
    }
    assertExact({
      tid: head?.sid ?? bd[0].gd.psid, gid: config.id, cc: "PGC",
      gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100, ge, mgcc: 0, fscc: 0,
    }, summary, label);
    const checkpoint = last ? Buffer.from(SlotCommonResponse.toBinary(last)).toString("base64") : null;
    await store.locked(file, (_, save) => save(checkpoint));
    gap = !last;
  }
  assert.deepStrictEqual({ groups: groups.length, bets: ids.size - start }, counts, file);
}
await store.close();

const initial = game.gameInfo(10_000_000);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = game.accept({ ...request, cs: coin / 100, ml }, initial);
    assert.equal(accepted.debit, coin * ml * 20);
    const { state, payout } = accepted.draw("1", 0, (n) => n - 1);
    assert.equal(state.now, 32400);
    assert.equal(state.snww[12], 32400);
    assert.equal(state.ctw, coin * ml * 4 * 32400 / 100);
    assert.equal(payout, 0);
    assert.equal(state.nst, config.cascade);
    assert.throws(() => game.accept({ ...request, id: "1", cs: coin / 100, ml: ml === 1 ? 2 : 1 }, state), /FREE_STAKE_LOCKED/);
  }
}
for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
  assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(game, request, initial, 1199, 0, () => "1", noRandom), /INSUFFICIENT_BALANCE/);
const trigger = game.accept(request, initial).draw("1", 0, () => 0).state;
assert.equal(trigger.now, 2025);
assert.equal(trigger.sc, 7);
assert.equal(trigger.fs?.s, 14);
assert.throws(() => game.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => game.accept({ ...request, id: "1", cs: 0.9 }, trigger), /FREE_STAKE_LOCKED/);
const next = game.accept({ ...request, id: "1" }, trigger);
assert.equal(next.debit, 0);
const again = next.draw("2", 0, () => 0).state;
assert.equal(again.fs?.as, 14);
assert.equal(again.fs?.s, 27);
assert.equal(again.psid, "1");
assert.deepStrictEqual(next.draw("2", 0, () => 0).state, again);
assert.deepStrictEqual(game.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(again)), 0), game.genRecord(again, 0));
console.log({ files: files.length, spins: ids.size, paid, free, cascades, partial, missingHeads, missingEnds });
