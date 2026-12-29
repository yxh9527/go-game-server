import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { DemoWallet } from "../../../../cache/slots/session";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { SlotCommonResponse, TreasuresAztecBetRequest } from "../../proto/87";
import { SlotsRpcDev } from "../../rpc/dev";
import type { SlotRecord } from "../../rpc/types";
import { Rounds } from "../../session/rounds";
import { config } from "./config";
import { Logic } from "./logic";
import { block, fall, freeAward, hashResult, nextStage, winTier, type Board } from "./utils";

type Row = SlotRecord["bd"][number] & {
  gd: Symbols & Pick<SlotCommonResponse,
    "sid" | "psid" | "blb" | "bl" | "st" | "nst" | "ge" | "aw" | "ssaw" | "cwc" | "gml" | "ngml" | "gwt" | "hashr" | "np" | "tw" | "ctw"
  > & {
    rs: (Omit<NonNullable<SlotCommonResponse["rs"]>, "rns"> & { rns: number[][] }) | null;
    fs: SlotCommonResponse["fs"] | null;
    fstc: SlotCommonResponse["fstc"] | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };
type Symbols = Pick<Board, "orl" | "torl" | "ebb">;
const request = TreasuresAztecBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, btt: 2, wk: "0_C" });
const unit = Math.round(request.cs * 100) * request.ml;
const noRandom = (): never => assert.fail("回放不应抽取额外随机数");

class LogicTest extends Logic {
  private readonly symbols: Symbols;

  /** 只保留两条原始符号流和多格符号的物理边界、框色。 */
  constructor({ orl, torl, ebb }: Symbols) {
    super();
    this.symbols = { orl, torl, ebb };
  }

  /** 新盘按块的物理顺序编号；连消沿用正式位移算法，只读补入图案与升金图案。 */
  protected override genSymbol(previous?: SlotCommonResponse): Board {
    const { orl, torl, ebb } = this.symbols;
    if (previous?.nst === config.drop || previous?.nst === config.freeDrop) {
      return fall(previous, (col, pos) => col === 6 ? torl[pos] : orl[pos]);
    }
    if (!previous) return { orl, torl, ebb };
    const blocks: Board["ebb"] = {};
    const ordered = Object.values(ebb).sort((a, b) => a.fp - b.fp);
    ordered.forEach(({ fp, lp, bt }, index) => {
      blocks[index + 1] = block(fp, lp, bt === 1);
    });
    return { orl, torl, ebb: blocks };
  }

  /** 缺页不构造虚假前驱；首张连消盘仅可读取现有块，之后仍由上把实算的消除结果补位。 */
  fragment(previous?: SlotCommonResponse) {
    return this.outcome(this.genSymbol(previous), unit);
  }
}

/** 对缺开头的尾段验证独立盘面及相邻记录差量。未知的累计基数、倍率起点和首把位移不作为开奖输入。 */
function checkTail(group: Group, name: string) {
  let previous: SlotCommonResponse | undefined;
  let prior: Row["gd"] | undefined;
  let balance = Math.round(group.bd[0].gd.blb * 100);
  let credited = 0;
  let remaining = group.bd.filter(r => r.gd.st === config.free).length;
  for (const row of group.bd) {
    const { tid, gd, bl, tba, twla } = row;
    const label = `${name} sid=${tid}`;
    const logic = new LogicTest(gd);
    const { state, baseWin } = logic.fragment(previous);
    const st = previous?.nst ?? gd.st;
    assert.ok(st === config.free || st === config.drop || st === config.freeDrop, label);
    const free = st === config.free || st === config.freeDrop;
    const cascade = st === config.drop || st === config.freeDrop;
    const award = freeAward(state.sc, baseWin > 0);
    if (st === config.free) remaining--;
    const nst = nextStage(free, baseWin > 0, remaining);
    Object.assign(state, {
      sid: tid, psid: group.tid, st, nst, ge: [nst === config.free ? 2 : 1, 11],
      cs: request.cs, ml: request.ml, pf: request.pf, wk: request.wk, wt: "C",
      blb: balance / 100, blab: balance / 100, tbb: unit * config.lines / 100,
    } satisfies Partial<SlotCommonResponse>);
    const record = logic.genRecord(state, row.bt);
    assertSameFields(record, row, label);
    assertSameFields(record.gd, gd, `${label}.gd`);
    const { gd: actual, bl: _balance, twla: _net, ...header } = record;
    const { gd: _gd, bl: _bl, twla: _twla, ...expectedHeader } = row;
    assertExact(header, expectedHeader, label);
    // 缺首时无法计算倍率起点和累计奖金；受影响的金额、校验串和阶段明细单独核对。
    const { rs, fs: _fs, fstc: _fstc, cwc: _cwc, aw: _aw, ssaw: _ssaw, gml: _gml, ngml: _ngml,
      gwt: _gwt, bl: _result, np: _np, tw: _tw, ctw: _ctw, hashr: _hashr, ...computed } = actual;
    const { rs: expectedRs, fs, fstc, cwc, aw, ssaw, gml, ngml, gwt, bl: after, np, tw, ctw, hashr, ...rest } = gd;
    assertExact(computed, rest, `${label}.gd`);
    if (previous || st === config.free) assertExact(rs, expectedRs, `${label}.gd.rs`);
    else {
      assert.ok(expectedRs, label);
      assertExact(Object.keys(expectedRs).sort(), ["bweb", "espt", "esst", "rns", "trns"], `${label}.gd.rs`);
      assert.equal(expectedRs.rns.length, 6, label);
      expectedRs.rns.forEach((symbols, col) => {
        assert.deepStrictEqual(symbols, state.orl.slice(col * 5, col * 5 + symbols.length), label);
      });
      assert.deepStrictEqual(expectedRs.trns, state.torl.slice(4 - expectedRs.trns.length), label);
      for (const [key, move] of Object.entries(expectedRs.espt)) {
        assertExact(Object.keys(move).sort(), ["np", "op"], `${label}.gd.rs.espt.${key}`);
        assert.equal(move.op.length, move.np.length, label);
        assert.deepStrictEqual(move.np, state.esb[+key].Value, label);
      }
      for (const [key, change] of Object.entries(expectedRs.esst)) {
        assertExact(Object.keys(change).sort(), ["ns", "os"], `${label}.gd.rs.esst.${key}`);
        assert.equal(change.ns, state.orl[state.ebb[+key].fp], label);
        assert.equal(!!expectedRs.bweb[+key], change.ns === config.wild, label);
      }
      for (const [key, block] of Object.entries(expectedRs.bweb)) {
        assert.equal(expectedRs.esst[+key]?.ns, config.wild, label);
        const old = expectedRs.espt[+key]?.op ?? state.esb[+key].Value;
        assertExact({ fp: old[0], lp: old.at(-1), bt: 1, ls: 0 }, block, `${label}.gd.rs.bweb.${key}`);
      }
    }
    assert.ok(fs && fstc && fstc[st] > 0, label);
    assert.ok(Number.isFinite(aw) && Number.isFinite(ssaw) && Number.isFinite(fs.aw) && Number.isSafeInteger(cwc), label);
    if (!prior) for (const [stage, count] of Object.entries(fstc)) {
      assert.ok([config.drop, config.free, config.freeDrop].some(s => String(s) === stage), label);
      assert.ok(Number.isSafeInteger(count) && count > 0, label);
    }
    assertExact(Object.keys(fs).sort(), ["as", "aw", "lwa", "s", "ts"], `${label}.gd.fs`);
    assert.equal(fs.s, remaining, label);
    assert.equal(fs.as, free ? award : 0, label);
    assert.equal(fs.lwa, 0, label);
    assert.equal(fs.ts, fs.s + (fstc[config.free] ?? 0), label);
    // 校验历史字段之间的守恒关系，不把倍率、派彩或计数器传给判奖逻辑。
    const cents = Math.round(bl * 100) - balance;
    assert.equal(cents / gml, baseWin, label);
    assert.equal(gwt, winTier(cents, unit * config.lines), label);
    assert.equal(gml, free ? 2 * (1 + (fstc[config.freeDrop] ?? 0)) : 1 + fstc[config.drop], label);
    if (nst === config.free && free) assert.equal(ngml, gml, label);
    else assert.equal(ngml, nst === config.base ? 1 : config.freeStep, label);
    if (prior) {
      assert.equal(gd.st, prior.nst, label);
      assertExact({ ...prior.fstc, [st]: (prior.fstc?.[st] ?? 0) + 1 }, fstc, `${label}.gd.fstc`);
      assert.equal(Math.round((aw - prior.aw) * 100), cents, label);
      assert.equal(Math.round((fs.aw - prior.fs!.aw) * 100), cents, label);
      assert.equal(fs.ts - prior.fs!.ts, award, label);
    }
    if (!cascade || prior) {
      assert.equal(Math.round(ssaw * 100), cents + (cascade ? Math.round(prior!.ssaw * 100) : 0), label);
      assert.equal(cwc, baseWin ? 1 + (cascade ? prior!.cwc : 0) : 0, label);
    } else if (!baseWin) assert.equal(cwc, 0, label);
    // 轮次与倍数仅在断言侧按计数核对，保留校验串的完整坐标、金额及格式。
    const turn = Object.values(fstc).reduce((sum, n) => sum + n, 0);
    assert.ok(hashr.startsWith(`${turn}:`), label);
    for (const match of hashr.matchAll(/#MT#(\d+)#/g)) assert.equal(match[1], String(gml), label);
    const normalized = hashr.replace(/^\d+:/, "0:").replaceAll(`#MT#${gml}#`, "#MT#0#");
    assert.equal(hashResult(state, unit * config.lines, cents), normalized, label);
    assert.equal(bl, (balance + cents) / 100, label);
    assertExact([0, cents / 100, bl, cents / 100, cents / 100, cents / 100], [tba, twla, after, np, tw, ctw], label);
    credited += cents;
    balance += cents;
    previous = state;
    prior = gd;
  }
  assert.equal(previous!.nst, config.base, `${name} sid=${group.tid}`);
  return { credited, balance };
}

/** 按历史时间逐把回放，整局核对金额、事件、时间与身份；仅跨缺页处重新取得钱包基线。 */
function replay() {
  const dir = new URL("../../../testData/", import.meta.url);
  const files = readdirSync(dir).filter(n => /^87-.*\.json$/.test(n)).sort();
  assert.ok(files.length);
  const ids = new Set<string>();
  let groups = 0, missingHead = 0, missingEnd = 0, fragments = 0, paid = 0, won = 0;
  for (const name of files) {
    const data: { groups: Group[]; counts: { bets: number; groups: number } } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    const start = ids.size;
    assert.equal(data.groups.length, data.counts.groups, name);
    let balance = 10_000_000;
    let previous: SlotCommonResponse | undefined;
    for (const [index, group] of data.groups.reverse().entries()) {
      const { bd, bt: groupTime, ...summary } = group;
      const label = `${name} sid=${bd[0].tid}`;
      groups++;
      for (const { tid, gd } of bd) {
        const at = `${name} sid=${tid}`;
        assert.equal(tid, gd.sid, at);
        assert.equal(group.tid, gd.psid, at);
        assert.ok(!ids.has(tid), at);
        ids.add(tid);
      }
      const fragment = bd[0].tid !== group.tid;
      let debit = 0, credited = 0;
      let ge: number[];
      if (fragment) {
        missingHead++;
        fragments += bd.length;
        ({ balance, credited } = checkTail(group, name));
        ge = [1, 2, 11];
        previous = undefined;
        assert.ok(Number.isSafeInteger(groupTime) && groupTime < bd[0].bt, label);
      } else {
        assert.equal(groupTime, bd[0].bt, label);
        let first: SlotCommonResponse | undefined;
        for (const row of bd) {
          const { tid, gd, bt } = row;
          const at = `${name} sid=${tid}`;
          const logic = new LogicTest(gd);
          previous ??= logic.gameInfo(balance);
          const accepted = logic.accept({ ...request, id: previous.sid }, previous);
          assert.equal(accepted.debit, first ? 0 : unit * config.lines, at);
          const { state, payout } = accepted.draw(tid, balance - accepted.debit, noRandom);
          const actual = logic.genRecord(state, bt);
          assertExact(actual, row, at);
          first ??= state;
          previous = state;
          debit += accepted.debit;
          credited += payout;
          balance += payout - accepted.debit;
        }
        ge = new Logic().events(first!, bd.length);
        if (previous!.nst !== config.base) {
          missingEnd++;
          previous = undefined;
          const next = data.groups[index + 1];
          if (next) balance = Math.round(next.bd[0].gd.blb * 100);
        }
      }
      assertExact({
        tid: fragment ? bd[0].gd.psid : bd[0].tid, gid: config.id, cc: "PGC", ge, mgcc: 0, fscc: 0,
        gtba: debit / 100, gtwa: credited / 100, gtwla: (credited - debit) / 100,
      }, summary, label);
      paid += debit;
      won += credited;
    }
    assert.equal(ids.size - start, data.counts.bets, name);
  }
  console.log({ files: files.length, groups, spins: ids.size, fullRows: ids.size - fragments, fragments, missingHead, missingEnd, debit: paid / 100, payout: won / 100 });
}

/** 用独立固定盘覆盖额外夺宝、末次免费加转及档位锁定。 */
function checkRules() {
  const logic = new Logic();
  const initial = logic.gameInfo(10_000_000);
  for (const coin of config.coinCents) {
    for (const ml of config.levels) {
      const turn = logic.accept({ ...request, cs: coin / 100, ml }, initial);
      assert.equal(turn.debit, coin * ml * 20);
      const { state, payout } = turn.draw("1", 0, n => n - 1);
      assert.equal(state.now, 2025);
      assert.equal(state.snww[12], 2025);
      assert.equal(payout, coin * ml * 4 * 2025);
      assert.equal(state.gwt, 4);
      assert.equal(state.nst, config.drop);
      assert.throws(() => logic.accept({ ...request, id: "1", ml: ml === 1 ? 2 : 1 }, state), /FREE_STAKE_LOCKED/);
      assert.deepStrictEqual(logic.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(state)), 0), logic.genRecord(state, 0));
    }
  }
  for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 1 }]) {
    assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
  }
  const orl = Array.from({ length: 30 }, (_, i) => 2 + Math.floor(i / 5));
  const blank = new LogicTest({ orl, torl: [8, 9, 10, 11], ebb: {} });
  const trigger = new LogicTest({ orl: [1, ...orl.slice(1)], torl: [1, 1, 1, 1], ebb: {} });
  let state = trigger.accept(request, initial).draw("1", 0, noRandom).state;
  assert.equal(state.now, 32400);
  assert.equal(state.fs?.s, 12);
  assert.throws(() => logic.accept(request, state), /STALE_SPIN/);
  assert.throws(() => logic.accept({ ...request, id: state.sid, cs: 0.9 }, state), /FREE_STAKE_LOCKED/);
  for (let i = 1; i <= 12; i++) {
    const turn = (i === 12 ? trigger : blank).accept({ ...request, id: state.sid }, state);
    assert.equal(turn.debit, 0);
    state = turn.draw(String(i + 1), 0, noRandom).state;
  }
  assert.deepStrictEqual(state.fs, { s: 12, ts: 24, as: 12, aw: 0, lwa: 0 });
  assert.equal(state.nst, config.free);
  assert.equal(state.psid, "1");
}

/** 在隔离的开发账本上重发付费与续转请求，验证候选结果、扣款和最终历史均不重复。 */
async function checkReplay() {
  const wallet = new DemoWallet();
  const rpc = new SlotsRpcDev(wallet);
  const store = new MemoryStore();
  const logic = new Logic();
  const user = await rpc.getUser(wallet.open(config.id)!.atk, config.id);
  let seed = 87001;
  // 首把固定在各轴末档，形成六轴中奖；补位开始改用固定种子。
  let draws = 0;
  const random = (n: number) => {
    if (++draws <= 34) return n - 1;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const rounds = new Rounds({ rpc, store, paidEnabled: true, random, log: console }, logic, config.id);
  let id = "0", spins = 0;
  try {
    do {
      const input = { ...request, id };
      const result = await rounds.play(user, input);
      const after = draws;
      const replayed = await rounds.play(user, input);
      assert.deepStrictEqual(logic.genRecord(replayed, 0), logic.genRecord(result, 0));
      assert.equal(draws, after);
      id = result.sid;
      spins++;
      if (logic.complete(result)) break;
    } while (spins < 2048);
    const player = wallet.player(user);
    assert.ok(spins > 1);
    assert.equal(player.rounds.length, 1);
    assert.equal(player.rounds[0].gtba, 12);
    assert.equal(player.rounds[0].bd.length, spins);
    assert.equal(player.user.cents, 10_000_000 + Math.round(player.rounds[0].gtwla * 100));
  } finally {
    await store.close();
  }
}

replay();
checkRules();
await checkReplay();
