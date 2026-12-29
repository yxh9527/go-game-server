import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { generateRound } from "../../core/round";
import { SlotCommonResponse as State, WildBanditoBetRequest, type WildBanditoRespin } from "../../proto/104";
import type { SlotRecord } from "../../rpc/types";
import { config, type Stage } from "./config";
import { Logic } from "./logic";
import { evaluate, freeAward, hashResult, nextStage, winTier } from "./utils";

// 历史 JSON 只定义相对生成类型的差异，不另立 Spin 协议。
type History = Omit<State, "ssb" | "ss" | "fs" | "rs" | "wp" | "lw" | "snww" | "ptbr" | "fstc" | "rwsp" |
  "pmt" | "fb" | "wbn" | "wfg" | "ocr" | "mr" | "ci"> & {
  [K in "ssb" | "ss" | "lw" | "snww" | "ptbr" | "fstc"]: State[K] | null;
} & {
  [K in "ab" | "pmt" | "fb" | "wbn" | "wfg" | "ocr" | "mr"]: null;
} & {
  wp: Record<number, number[]> | null;
  rwsp: Record<number, number> | null;
  rs: (Pick<WildBanditoRespin, "bsb" | "sspt"> & { rns: number[][]; rnss: number[][] }) | null;
  fs: NonNullable<State["fs"]> | null;
};
type Detail = SlotRecord["bd"][number] & { gd: History };
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };
const request = WildBanditoBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2 });
const noRandom = (): never => assert.fail("历史回放不应额外抽取符号");

class LogicTest extends Logic {
  private readonly orl: number[];
  private readonly gold: Set<number>;

  /** 只接收原始符号及金框标记；正常回放不使用样本框号、消除位置或补落数据。 */
  constructor(orl: number[], frames: number[]) {
    super();
    this.orl = orl;
    this.gold = new Set(frames);
  }

  /** 只为正式逻辑要求补入的位置提供新符号，保留格和金框位移仍由正式逻辑计算。 */
  protected override genSymbol(_st: Stage, pos: number) {
    return { symbol: this.orl[pos], gold: this.gold.has(pos) };
  }

  /** 缺头且首把为连消时，首个可见原盘连同残留金框编号是唯一可用的盘面起点。 */
  fragmentBoard(st: Stage, prior: State | undefined, frames: State["ssb"] | null) {
    if (!prior && (st === config.cascade || st === config.freeCascade)) {
      return State.create({ orl: this.orl, ssb: frames ?? {} });
    }
    return this.board(st, prior ?? State.create(), noRandom);
  }
}

/** 缺前缀时不捏造上一把或反推初始倍率。重算盘面与基础奖，在断言侧核对倍率、流水和各累计量的差值。 */
function checkFragment(group: Group, file: string) {
  const { bd } = group;
  let board: State | undefined;
  const awards: number[] = [];
  const events = new Set<number>();
  const unit = Math.round(request.cs * 100) * request.ml;
  const bet = unit * config.baseBet;
  let balance = Math.round(bd[0].gd.blb * 100);
  let total = 0;
  let previous: Detail["gd"] | undefined;
  for (const record of bd) {
    const { gd, tid, bl, bt } = record;
    const label = `${file} sid=${tid}`;
    const st = (previous?.nst ?? gd.st) as Stage;
    assert.ok(st === config.cascade || st === config.free || st === config.freeCascade, label);
    const free = st !== config.cascade;
    const logic = new LogicTest(gd.orl, Object.values(gd.ssb ?? {}));
    const state: State = logic.fragmentBoard(st, board, gd.ssb);
    const raw = evaluate(state, unit);
    const added = freeAward(state);
    Object.assign(state, {
      sid: tid, psid: group.tid, st, cs: request.cs, ml: request.ml, pf: request.pf, wk: request.wk, wt: "C",
      tbb: bet / 100, blb: balance / 100, blab: balance / 100, ge: [free || added ? 2 : 1, 11],
    } satisfies Partial<State>);
    events.add(state.ge[0]);
    const actual = logic.genRecord(state, bt);
    assertSameFields(actual, record, label);
    assertSameFields(actual.gd, gd, `${label}.gd`);
    const { gd: panel, bl: _balance, twla: _net, ...header } = actual;
    const { gd: _gd, bl: _bl, twla: _twla, ...expectedHeader } = record;
    assertExact(header, expectedHeader, label);
    const amount = Math.round(bl * 100) - balance;
    const multiplier = free ? gd.fs!.gm : gd.gm;
    assert.ok(Number.isSafeInteger(multiplier) && multiplier >= 1, label);
    assert.equal(amount / multiplier, raw, label);
    // 缺失的连消、免费计数影响倍率、派彩和下个阶段；这些字段逐项以钱包、相邻增量及剩余把数验证。
    const { rs, fs, gm, cwc, fstc, aw, ssaw, hashr, nst, bl: _after, np, tw, ctw, gwt, ...rest } = gd;
    const { rs: _rs, fs: _fs, gm: _gm, cwc: _cwc, fstc: _fstc, aw: _aw, ssaw: _ssaw, hashr: _hashr, nst: _nst,
      bl: _result, np: _np, tw: _tw, ctw: _ctw, gwt: _gwt, ...computed } = panel;
    assertExact(computed, rest, `${label}.gd`);
    assert.equal(bl, (balance + amount) / 100, label);
    assert.deepStrictEqual([gd.bl, np, tw, ctw, gwt], [bl, amount / 100, amount / 100, amount / 100, winTier(amount, bet)], label);
    assert.deepStrictEqual([record.tba, record.twla], [0, amount / 100], label);
    if (previous || st === config.free) assertExact(panel.rs, rs, `${label}.gd.rs`);
    else {
      // 首次落盘前的消除集合及框号不可见；补入列必须与原盘顶部及金框相符。
      assert.ok(rs, label);
      assertExact(Object.keys(rs).sort(), ["bsb", "rns", "rnss", "sspt"], `${label}.gd.rs`);
      assert.equal(rs.rnss.length, 5, label);
      assert.ok(Array.isArray(rs.bsb) && rs.bsb.every((id, i) => Number.isSafeInteger(id) && id > (rs.bsb[i - 1] ?? 0)), label);
      assert.equal(rs.rns.length, 5, label);
      const gold = new Set(Object.values(state.ssb));
      for (const [col, values] of rs.rns.entries()) {
        assert.deepStrictEqual(values, state.orl.slice(col * 5, col * 5 + values.length), label);
        assert.deepStrictEqual(rs.rnss[col], values.flatMap((_, i) => gold.has(col * 5 + i) ? [i] : []), label);
      }
      for (const [key, move] of Object.entries(rs.sspt)) {
        assertExact(Object.keys(move).sort(), ["np", "op"], `${label}.gd.rs.sspt.${key}`);
        assert.equal(move.np, state.ssb[+key], label);
        assert.ok(move.op < move.np && Math.floor(move.op / 5) === Math.floor(move.np / 5), label);
      }
    }
    assert.ok(Number.isFinite(aw) && Number.isFinite(ssaw) && Number.isSafeInteger(cwc), label);
    assert.ok(fstc && fstc[st] > 0, label);
    if (!previous) for (const [stage, count] of Object.entries(fstc)) {
      assert.ok([config.cascade, config.free, config.freeCascade].some(s => String(s) === stage), label);
      assert.ok(Number.isSafeInteger(count) && count > 0, label);
    }
    assert.equal(gm, free ? 1 : 1 + fstc[config.cascade], label);
    if (previous) {
      assert.deepStrictEqual(fstc, { ...previous.fstc, [st]: (previous.fstc![st] ?? 0) + 1 }, label);
      assert.equal(Math.round((aw - previous.aw) * 100), amount, label);
      assert.equal(Math.round((ssaw - (rs ? previous.ssaw : 0)) * 100), amount, label);
      assert.equal(cwc, raw ? previous.cwc + 1 : 0, label);
    } else {
      if (!raw || !rs) assert.equal(cwc, raw ? 1 : 0, label);
      else assert.ok(cwc >= 2, label);
      if (!rs) assert.equal(ssaw, amount / 100, label);
    }
    if (!free) assert.equal(ssaw, aw, label);
    if (free || added) {
      assert.ok(fs, label);
      assertExact(Object.keys(fs).sort(), ["aw", "gm", "nosa", "s", "ts"], `${label}.gd.fs`);
      assert.ok(Number.isFinite(fs.aw) && Number.isSafeInteger(fs.s) && Number.isSafeInteger(fs.ts), label);
      assert.equal(fs.nosa, added, label);
      assert.equal(fs.gm, 1 + (fstc[config.freeCascade] ?? 0), label);
      assert.equal(fs.ts - fs.s, fstc[config.free] ?? 0, label);
      if (!free) assert.deepStrictEqual(fs, { s: added, ts: added, nosa: added, aw: 0, gm: 1 }, label);
      else if (previous?.fs) {
        assert.equal(Math.round((fs.aw - previous.fs.aw) * 100), amount, label);
        assert.equal(fs.ts - previous.fs.ts, added, label);
      }
    } else assert.equal(fs, null, label);
    // 轮号、倍数和总奖独立与计数及钱包差额核对；盘面、中奖坐标和投注串由正式方法重建。
    const turn = Object.values(fstc).reduce((sum, n) => sum + n, 0);
    assert.ok(hashr.startsWith(`${turn}:`), label);
    const mt = fs?.gm ?? gm;
    for (const match of hashr.matchAll(/#MT#(\d+)#/g)) assert.equal(match[1], String(mt), label);
    const normalized = hashr.replace(/^\d+:/, "0:").replaceAll(`#MT#${mt}#`, "#MT#0#");
    assert.equal(hashResult(state, bet, amount), normalized, label);
    assert.equal(nst, nextStage(free, raw, fs?.s ?? 0), label);
    board = state;
    awards.push(added);
    previous = gd;
    balance += amount;
    total += amount;
  }
  // 片段保留了完整尾部，从末把向前数实际免费转，扣掉可见重触发，不使用缺失的初始次数。
  let remaining = 0;
  for (let i = bd.length - 1; i >= 0; i--) {
    const { gd, tid } = bd[i];
    if (gd.fs) assert.equal(gd.fs.s, remaining, `${file} sid=${tid}`);
    remaining += Number(gd.st === config.free) - awards[i];
  }
  assert.equal(bd.at(-1)!.gd.nst, config.base, `${file} sid=${bd.at(-1)!.tid}`);
  return { payout: total, ge: [...events].sort().concat(11) };
}

/** 从每份抓包的试玩钱包起点推进；仅在缺页断点重新取得钱包基线，绝不导入样本中奖状态。 */
async function replay() {
  const dir = new URL("../../../testData/", import.meta.url);
  const files = readdirSync(dir).filter((file) => /^104-.*\.json$/.test(file)).sort();
  assert.ok(files.length);
  const ids = new Set<string>();
  const store = new MemoryStore();
  const game = new Logic();
  let groups = 0, fullRows = 0, fragmentRows = 0, missingHead = 0, missingTail = 0;
  for (const file of files) {
    const capture: { gid: string; counts: { groups: number; bets: number }; groups: Group[] } =
      JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    assert.equal(capture.gid, String(config.id), file);
    const start = ids.size;
    for (const group of capture.groups.reverse()) {
      const { bd, bt, ...summary } = group;
      const tid = group.tid;
      const label = `${file} sid=${bd[0].tid}`;
      const fragment = bd[0].tid !== tid;
      for (const row of bd) {
        const where = `${file} sid=${row.tid}`;
        assert.equal(row.gd.psid, tid, where);
        assert.equal(row.gd.sid, row.tid, where);
        assert.ok(!ids.has(row.tid), where);
        ids.add(row.tid);
      }
      let debit = 0, payout = 0;
      let ge: number[];
      let checkpoint: string | null = null;
      if (fragment) {
        missingHead++;
        fragmentRows += bd.length;
        assert.ok(Number.isSafeInteger(bt) && bt < bd[0].bt, label);
        ({ payout, ge } = checkFragment(group, file));
      } else {
        const snapshot = await store.locked(file, async (value) => value);
        let previous = snapshot ? State.fromBinary(Buffer.from(snapshot, "base64"))
          : game.gameInfo(ids.size - start === bd.length ? 10_000_000 : Math.round(bd[0].gd.blb * 100));
        let first: State | undefined;
        assert.equal(bt, bd[0].bt, label);
        for (const row of bd) {
          const where = `${file} sid=${row.tid}`;
          const logic = new LogicTest(row.gd.orl, Object.values(row.gd.ssb ?? {}));
          const accepted = logic.accept({ ...request, id: previous.sid }, previous);
          const turn = accepted.draw(row.tid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
          assertExact(logic.genRecord(turn.state, row.bt), row, where);
          debit += accepted.debit;
          payout += turn.payout;
          previous = turn.state;
          first ??= previous;
          fullRows++;
        }
        ge = game.events(first!, bd.length, previous);
        if (game.complete(previous)) checkpoint = Buffer.from(State.toBinary(previous)).toString("base64");
        else missingTail++;
      }
      await store.locked(file, (_, save) => save(checkpoint));
      assertExact({
        tid: fragment ? bd[0].gd.psid : bd[0].tid, gid: config.id, cc: "PGC", ge, mgcc: 0, fscc: 0,
        gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100,
      }, summary, label);
      groups++;
    }
    assert.deepStrictEqual(capture.counts, { groups: capture.groups.length, bets: ids.size - start }, file);
  }
  await store.close();
  console.log({ files: files.length, groups, spins: ids.size, fullRows, fragmentRows, missingHead, missingTail });
}

/** 固定随机源验证各档 1024 路、余额边界、前驱幂等、金框变百搭和免费重触发。 */
function checkRules() {
  const game = new Logic();
  const initial = game.gameInfo(10_000_000);
  for (const c of config.coinCents) {
    for (const ml of config.levels) {
      const accepted = game.accept({ ...request, cs: c / 100, ml }, initial);
      assert.equal(accepted.debit, c * ml * 20);
      const { state, payout } = accepted.draw("1", 0, (n) => n - 1);
      assert.equal(state.snww[10], 1024);
      assert.equal(payout, c * ml * 6 * 1024);
      assert.equal(state.gwt, 4);
      assert.equal(state.nst, config.cascade);
      assert.throws(() => game.accept({ ...request, id: "1", ml: ml === 1 ? 2 : 1 }, state), /FREE_STAKE_LOCKED/);
    }
  }
  for (const change of [{ cs: NaN }, { cs: 0 }, { cs: 0.30001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 },
    { ab: 1 }, { fb: 1 }, { sw: 1 }, { sfb: 1 }]) {
    assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
  }
  assert.throws(() => generateRound(game, request, initial, 1199, 0, noRandom, noRandom), /INSUFFICIENT_BALANCE/);
  const trigger = new LogicTest([2,1,2,2,2, 3,1,3,3,3, 4,1,4,4,4, 5,1,5,5,5, 6,6,6,6,6], [12,13,14]);
  const paid = trigger.accept(request, initial);
  const first = paid.draw("1", 0, noRandom).state;
  assert.deepStrictEqual(first.fs, { aw: 0, gm: 1, nosa: 14, s: 14, ts: 14 });
  assert.deepStrictEqual(first, paid.draw("1", 0, noRandom).state);
  assert.throws(() => game.accept(request, first), /STALE_SPIN/);
  assert.throws(() => game.accept({ ...request, id: "1", cs: 0.9 }, first), /FREE_STAKE_LOCKED/);
  const free = trigger.accept({ ...request, id: "1" }, first);
  assert.equal(free.debit, 0);
  const extra = free.draw("2", 0, noRandom).state;
  assert.deepStrictEqual(extra.fs, { aw: 0, gm: 1, nosa: 14, s: 27, ts: 28 });
  const win = game.accept({ ...request, id: "2" }, extra).draw("3", 0, (n) => n - 1).state;
  assert.deepStrictEqual(win.rl.slice(10, 15), [10, 0, 0, 0, 0]);
  assert.equal(win.nst, config.freeCascade);
  const next = game.accept({ ...request, id: "3" }, win).draw("4", 0, (n) => n - 1).state;
  assert.equal(next.fs!.gm, 2);
  assert.equal(next.fs!.s, win.fs!.s);
  assert.equal(next.tw, win.tw * 2);
  assert.equal(next.psid, "1");
  assert.deepStrictEqual(game.genRecord(State.fromBinary(State.toBinary(next)), 0), game.genRecord(next, 0));
  assert.throws(() => generateRound(game, request, initial, 1200, 0, () => "1", (n) => n - 1), /ROUND_TOO_LONG/);
}

/** 用同一随机序列验证整局预生成、续转预占与各档归一化返奖，统计仅作离线回归。 */
function checkRounds() {
  const game = new Logic();
  let reference: number | undefined;
  for (const [cs, ml] of [[0.03, 1], [0.3, 2], [0.9, 10]]) {
    let seed = 104001, spins = 0, debit = 0, payout = 0;
    let state = game.gameInfo(10_000_000);
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor(seed / 2 ** 32 * n);
    };
    const rounds = 1000;
    for (let i = 0; i < rounds; i++) {
      const cents = Math.round(state.bl * 100);
      const plan = generateRound(game, { ...request, id: state.sid, cs, ml }, state, cents, i, () => String(++spins), random);
      const win = plan.spins.reduce((sum, turn) => sum + turn.payout, 0);
      state = plan.spins.at(-1)!.state;
      assert.equal(plan.reserve, win - plan.spins[0].payout);
      assert.equal(state.bl, (cents - plan.debit + win) / 100);
      assert.equal(state.aw, win / 100);
      assert.equal(state.psid, plan.spins[0].state.sid);
      assert.equal(state.nst, config.base);
      debit += plan.debit;
      payout += win;
    }
    const rtp = payout / debit;
    reference ??= rtp;
    assert.equal(rtp, reference);
    console.log({ cs, ml, rounds, spins, debit: debit / 100, payout: payout / 100, rtp, target: "未提供" });
  }
}

await replay();
checkRules();
checkRounds();
