import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readFileSync, readdirSync } from "node:fs";
import { DoubleFortuneBetRequest, SlotCommonResponse } from "../../proto/48";
import { config } from "./config";
import { Logic } from "./logic";
import { hashResult, historyPanel } from "./utils";

// 9 份抓包与在线 demo 均使用此投注。回放不从 gd 导入下注、派彩或任一状态字段。
const request = DoubleFortuneBetRequest.create({
  id: "0",
  cs: 0.3,
  ml: 2,
  wk: "0_C",
  pf: 2,
  btt: 2,
});
const noRandom = (): never => assert.fail("unrecorded draw");

// 只提供历史的停轴位置；判线、计奖、状态推进和校验串全部走正式实现。
class LogicTest extends Logic {
  private readonly boards: number[][];

  constructor(bottom: number[], top?: number[]) {
    super();
    this.boards = top ? [bottom, top] : [bottom];
  }

  /** 按先下盘、后上盘的顺序提供样本符号，不注入任何中奖结果。 */
  protected override genSymbol() {
    assert.ok(this.boards.length, "unexpected extra board");
    return this.boards.shift()!;
  }

  // 仅有免费局尾段时，没有可推进的前置状态，但双盘仍能独立判奖。
  fragment() {
    const bottomSymbols = this.genSymbol();
    const topSymbols = this.genSymbol();
    return this.outcome(request, bottomSymbols, topSymbols);
  }
}

interface Capture {
  groups: {
    tid: string;
    bt: number;
    gtba: number;
    gtwa: number;
    gtwla: number;
    bd: {
      tid: string;
      bl: number;
      tba: number;
      twla: number;
      bt: number;
      gd: Pick<
        SlotCommonResponse,
        "rl" | "sid" | "psid" | "blb" | "blab" | "bl" | "nst" | "cwc" | "pcwc" | "hashr"
      > & {
        fs: { rl: number[]; aw: number; s: number; ts: number } | null;
        aw: number;
        fstc: Record<number, number>;
      };
    }[];
  }[];
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^48-\d+\.json$/.test(name));
assert.ok(files.length > 0);
let spins = 0,
  paid = 0,
  truncated = 0,
  multiplied = 0;
const ids = new Set<string>();
// 回放专用内存检查点。生产构建排除 cache 和 logicTest，不连接钱包或 Redis。
const { MemoryStore } = await import("../../../../cache/slots/memoryStore");
const store = new MemoryStore();
for (const name of files) {
  const { groups }: Capture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  let streakKnown = true;
  for (const group of groups.reverse()) {
    let previous = await store.locked(name, async (raw) =>
      raw ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64")) : undefined,
    );
    let debit = 0,
      credited = 0;
    const fragment = group.bd[0].tid !== group.tid;
    const { bd, bt: startTime, ...summary } = group;
    const groupLabel = `${name} sid=${bd[0].tid}`;
    assert.ok(fragment ? startTime < bd[0].bt : startTime === bd[0].bt, groupLabel);
    let priorTail: typeof bd[number]["gd"] | undefined;
    if (fragment || group.bd.at(-1)!.gd.nst !== 1) truncated++;
    for (const record of group.bd) {
      const { tid, tba, twla, bl, bt, gd } = record;
      const label = `${name} sid=${tid}`;
      assert.equal(gd.psid, group.tid, label);
      assert.equal(tid, gd.sid, label);
      assert.ok(!ids.has(tid), label);
      ids.add(tid);
      const logic = await new LogicTest(gd.rl, gd.fs?.rl);
      let cost: number, win: number;
      if (fragment) {
        const { bottom, top, bet, payout, scatter, factor, gwt, rwsp } = logic.fragment();
        assert.ok(top);
        // 残页没有免费局前缀，累计量以连续差值校验；其余字段仍整包对拍。
        const { fs, fstc, aw, cwc, blb, ...visible } = gd;
        assert.ok(fs && fstc, label);
        const { s, ts, aw: freeWin, ...upper } = fs;
        const turn = ts - s;
        assert.ok(Number.isSafeInteger(turn) && turn > 0 && s >= 0 && ts >= config.freeSpins, label);
        assertExact(fstc, { [config.free]: turn }, label);
        assert.equal(freeWin, aw, label);
        assert.ok(Number.isSafeInteger(cwc) && (payout ? cwc > 0 : cwc === 0), label);
        if (priorTail) {
          assert.equal(blb, priorTail.bl, label);
          assert.equal(aw, Math.round((priorTail.aw + payout / 100) * 100) / 100, label);
          assert.equal(turn, priorTail.fstc[config.free] + 1, label);
          assert.equal(ts, priorTail.fs!.ts + scatter, label);
          assert.equal(cwc, payout ? priorTail.cwc + 1 : 0, label);
        }
        const next = s ? config.free : config.base;
        assertExact(upper, { ...historyPanel(top), as: scatter || null, fsm: factor > 1 ? factor : null }, `${label}.gd.fs`);
        assertExact(visible, {
          ...historyPanel(bottom), st: config.free, nst: next, sid: tid, psid: group.tid, ge: [next, 11],
          tb: 0, tbb: bet / 100, tw: payout / 100, ctw: payout / 100, np: payout / 100,
          blab: blb, bl: (Math.round(blb * 100) + payout) / 100, gwt, rwsp: JSON.parse(rwsp),
          hashr: hashResult(turn, bottom, top, bet, factor, payout), sc: 0, pcwc: 0,
          cs: request.cs, ml: request.ml, pf: request.pf, wk: request.wk, wt: "C", wid: 0,
          crtw: 0, imw: false, ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
        }, `${label}.gd`);
        const { gd: _gd, ...outer } = record;
        assertExact(outer, { tid, bt, bl: gd.bl, tba: 0, twla: payout / 100 }, label);
        priorTail = gd;
        cost = 0;
        win = payout;
        if (factor > 1) multiplied++;
      } else {
        // 缺页后只用首把扣款前余额恢复钱包基线，其余状态仍从初盘开始推演。
        previous ??= logic.gameInfo(streakKnown ? 10_000_000 : Math.round(gd.blb * 100));
        const accepted = logic.accept({ ...request, id: previous.sid }, previous);
        cost = accepted.debit;
        const { state, payout } = accepted.draw(
          tid,
          Math.round(previous.bl * 100) - cost,
          noRandom,
        );
        win = payout;
        const result = logic.genRecord(state, bt);
        if (!win) streakKnown = true;
        if (streakKnown) {
          assertExact(result, record, label);
        } else {
          // 缺页前的连赢次数不可恢复；遇到首次未中奖后再对拍全部字段。
          assertSameFields(result.gd, gd, `${label}.gd`);
          assert.ok(Number.isSafeInteger(gd.cwc) && gd.cwc >= state.cwc, label);
          assert.ok(Number.isSafeInteger(gd.pcwc) && gd.pcwc >= state.pcwc && gd.pcwc <= gd.cwc, label);
          const { cwc: _actualCwc, pcwc: _actualPcwc, ...actual } = result.gd;
          const { cwc: _expectedCwc, pcwc: _expectedPcwc, ...expected } = gd;
          assertExact({ ...result, gd: actual }, { ...record, gd: expected }, label);
        }
        previous = state;
        if (state.st === 1) paid++;
        if (state.fs?.fsm) multiplied++;
      }
      assert.equal(cost / 100, tba, label);
      assert.equal((win - cost) / 100, twla, label);
      assert.equal(Math.round((gd.blb - gd.blab) * 100), cost, label);
      assert.equal(Math.round((bl - gd.blab) * 100), win, label);
      assert.equal(bl, gd.bl, label);
      debit += cost;
      credited += win;
      spins++;
    }
    if (fragment || previous?.nst === config.free) {
      previous = undefined;
      streakKnown = false;
    }
    const checkpoint = previous
      ? Buffer.from(SlotCommonResponse.toBinary(previous)).toString("base64")
      : null;
    await store.locked(name, (_, save) => save(checkpoint));
    const ge = bd.at(-1)!.gd.nst === config.free ? [2, 11] : bd.length > 1 ? [1, 2, 11] : [1, 11];
    assertExact({ tid: bd[0].gd.psid, gid: config.id, cc: "PGC", ge, gtba: debit / 100,
      gtwa: credited / 100, gtwla: (credited - debit) / 100, mgcc: 0, fscc: 0 }, summary, groupLabel);
  }
}

await store.close();
const logic = await new Logic();
const initial = logic.gameInfo(10000000);
// 在线 demo 的独立盘面，覆盖第 13 线、赔率文本和金额格式。
const live = await new LogicTest([9, 5, 11, 8, 5, 8, 18, 3, 5, 9, 17, 3, 3, 11, 7]);
const sample = live.accept(request, initial).draw("1", 0, noRandom).state;
assert.equal(sample.rwsp, '{"0":{"13":15.0}}');
assert.equal(sample.hashr, "0:9;8;18;9;3#5;5;3;17;11#11;8;5;3;7#R#5#011122#MV#18.0#MT#1#MG#9.0#");
assert.equal(sample.tw, 9);
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = logic.accept({ ...request, cs: c / 100, ml }, initial);
    assert.equal(accepted.debit, c * ml * 30);
    const { state } = accepted.draw("1", 0, (n) => n - 1);
    assert.equal(state.tw, (30 * 300 * c * ml) / 100);
    assert.equal(state.nk[30], 10);
    assert.equal(state.gwt, 4);
  }
}
for (const change of [
  { cs: 0.30001 },
  { cs: 0 },
  { cs: NaN },
  { ml: 0 },
  { ml: 11 },
  { ml: 1.5 },
]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
const triggered = logic.accept(request, initial).draw("1", 0, () => 0).state;
assert.equal(triggered.fs?.s, 8);
assert.throws(() => logic.accept(request, triggered), /STALE_SPIN/);
assert.throws(() => logic.accept({ ...request, id: "1", ml: 1 }, triggered), /FREE_STAKE_LOCKED/);
const next = logic.accept({ ...request, id: "1" }, triggered);
assert.equal(next.debit, 0);
const free = next.draw("2", 0, () => 0).state;
assert.equal(free.fs?.as?.Value, 6);
assert.equal(free.fs?.s, 13);
assert.equal(free.fs?.fsm?.Value, 8);
assert.equal(free.psid, "1");
assert.deepStrictEqual(
  logic.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(free)), 0),
  logic.genRecord(free, 0),
);
console.log({ files: files.length, spins, paid, free: spins - paid, multiplied, truncated });
