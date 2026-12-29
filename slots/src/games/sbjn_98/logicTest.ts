import assert from "node:assert/strict";
import { assertExact } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import { FortuneOxBetRequest, SlotCommonResponse } from "../../proto/98";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";

const request = FortuneOxBetRequest.create({ id: "0", cs: 0.3, ml: 2, wk: "0_C", pf: 2, btt: 2 });
const normal = (n: number) => n - 1;
const teaser = () => config.oxWeight;
const ox = () => 0;

class LogicTest extends Logic {
  private readonly board: number[];

  /** 每把只注入一张原始停轴，不传入样本状态、中奖信息或计数器。 */
  constructor(board: number[]) {
    super();
    this.board = board;
  }

  /** 所有模式共用同一张样本盘面，正式结算不得修改它。 */
  protected override genSymbol() {
    return this.board;
  }
}

type Detail = SlotRecord["bd"][number] & { gd: Pick<SlotCommonResponse, "rl"> };
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };
const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^98-.*\.json$/.test(name)).sort();
assert.ok(files.length > 0, "没有找到 98 号游戏的回放数据");
const store = new MemoryStore();
const game = new Logic();
const ids = new Set<string>();
let paid = 0, respins = 0, multiplied = 0, teasers = 0;
for (const name of files) {
  const capture: { gid: string; counts: { groups: number; bets: number }; groups: Group[] } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(capture.gid, String(config.id), name);
  const start = ids.size;
  for (const group of capture.groups.reverse()) {
    const label = `${name} sid=${group.tid}`;
    let previous = await store.locked(name, async (raw) => raw
      ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64"))
      : game.gameInfo(10_000_000));
    let debit = 0, payout = 0;
    const bd: Detail[] = [];
    let first: SlotCommonResponse | undefined;
    for (const [index, record] of group.bd.entries()) {
      const { tid, bt, gd } = record;
      const where = `${name} sid=${tid}`;
      assert.ok(!ids.has(tid), where);
      ids.add(tid);
      const logic = new LogicTest(gd.rl);
      const accepted = logic.accept({ ...request, id: previous.sid }, previous);
      const cents = Math.round(previous.bl * 100) - accepted.debit;
      const primary = accepted.draw(tid, cents, normal);
      const candidates = [primary];
      if (accepted.debit) {
        // 客户端 isRespinTeaser 是独立随机提示。同一停轴可有两种提示，不能用 gd.rtf 控制开奖。
        candidates.push(accepted.draw(tid, cents, teaser));
        if (gd.rl.slice(0, 3).every((symbol, i) => symbol === gd.rl[8 + i])) {
          candidates.push(accepted.draw(tid, cents, ox));
        }
        paid++;
      } else {
        assertExact(gd.rl.slice(0, 3), gd.rl.slice(8, 11), where);
        respins++;
      }
      // 只按同一局是否还有后续请求确定可推进的分支，提示不参与下一把的状态选择。
      const last = index === group.bd.length - 1;
      const paths = candidates.filter(({ state }) => logic.complete(state) === last);
      assert.ok(paths.length, `${where} 局内请求链与状态不符`);
      const result = paths[0];
      previous = result.state;
      first ??= previous;
      debit += accepted.debit;
      payout += result.payout;
      if (previous.im) multiplied++;
      // 整条记录必须与一个独立生成的合法结果完全一致。匹配只用于断言，不将选中的记录传回逻辑。
      const records = paths.map(({ state }) => logic.genRecord(state, bt));
      const actual = records.find((candidate) => isDeepStrictEqual(candidate, record)) ?? records[0];
      assertExact(actual, record, where);
      if (actual.gd.rtf) teasers++;
      bd.push(actual);
    }
    assert.ok(first, label);
    assertExact({
      tid: first.sid, gid: config.id, cc: "PGC", bt: bd[0].bt,
      gtba: debit / 100, gtwa: payout / 100, gtwla: (payout - debit) / 100,
      ge: game.events(first, bd.length), mgcc: 0, fscc: 0, bd,
    }, group, label);
    const saved = Buffer.from(SlotCommonResponse.toBinary(previous)).toString("base64");
    await store.locked(name, (_, save) => save(saved));
  }
  assertExact({ groups: capture.groups.length, bets: ids.size - start }, capture.counts, name);
}
await store.close();

const initial = game.gameInfo(10_000_000);
assert.equal(initial.ci?.mxl, 10);
assert.equal(initial.ci?.maxwm?.Value, 2000);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = game.accept({ ...request, cs: coin / 100, ml }, initial);
    assert.equal(accepted.debit, coin * ml * 10);
    const { state, payout } = accepted.draw("1", 0, ox);
    assert.equal(payout, accepted.debit * 2000);
    assert.equal(state.lw[1], coin * ml * 2);
    assert.equal(state.im, true);
    assert.equal(state.gwt, 4);
    assert.equal(state.wc, 0);
    assert.deepStrictEqual(state.ge, [3, 11]);
  }
}
for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }]) {
  assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(game, request, initial, 599, 1, () => "1", ox), /INSUFFICIENT_BALANCE/);

// 首次 222/3333/222 未中，下一把全百搭。整局只扣一次，后续奖金全部预占。
const draws = [0, 0, 2, 0, 3, 0, 0, 0, 0];
let cursor = 0, sid = 0;
const plan = generateRound(game, request, initial, 600, 1, () => String(++sid), (n) => {
  const draw = draws[cursor++];
  assert.ok(draw >= 0 && draw < n);
  return draw;
});
assert.equal(plan.debit, 600);
assert.equal(plan.reserve, 1_200_000);
assert.equal(plan.spins.length, 2);
const [first, last] = plan.spins.map((spin) => spin.state);
assert.deepStrictEqual(first.rl, [2, 2, 2, 99, 3, 3, 3, 3, 2, 2, 2, 99]);
assert.equal(first.nst, 4);
assert.equal(first.rc, 1);
assert.deepStrictEqual(game.events(first, 1), [2, 11]);
assert.deepStrictEqual(game.events(first, 2), [2, 3, 11]);
assert.equal(last.psid, first.sid);
assert.equal(last.tb, 0);
assert.equal(last.bl, 12000);
assert.equal(last.rc, 2);
assert.equal(game.complete(last), true);
assert.throws(() => game.accept(request, first), /STALE_SPIN/);
for (const change of [{ cs: 0.1 }, { ml: 1 }]) {
  assert.throws(() => game.accept({ ...request, ...change, id: first.sid }, first), /FREE_STAKE_LOCKED/);
}
const again = game.accept({ ...request, id: first.sid }, first);
assert.equal(again.debit, 0);
assert.deepStrictEqual(again.draw(last.sid, 0, ox).state, last);
assert.deepStrictEqual(game.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(last)), 1), game.genRecord(last, 1));

// 两种普通图案与百搭组成十条中奖线时不能乘十。预告只改变展示，不影响计奖和重转。
const mixed = new LogicTest([6, 7, 7, 99, 0, 0, 0, 0, 0, 0, 0, 99]);
const spin = mixed.accept(request, initial);
const plain = spin.draw("1", 0, normal).state;
const preview = spin.draw("1", 0, teaser).state;
assert.equal(plain.rtf, false);
assert.equal(preview.rtf, true);
assert.deepStrictEqual({ ...plain, rtf: true }, { ...preview });
assert.equal(plain.tw, 21.6);
assert.equal(plain.im, false);
assert.equal(plain.wc, 7);
assert.equal(plain.rwsp, '{"1":5.0,"2":5.0,"3":5.0,"4":3.0,"5":3.0,"6":3.0,"7":3.0,"8":3.0,"9":3.0,"10":3.0}');
console.log({ files: files.length, spins: ids.size, paid, respins, multiplied, teasers });
