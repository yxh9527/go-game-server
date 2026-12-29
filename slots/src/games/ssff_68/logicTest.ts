import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import { HipHopPandaBetRequest, SlotCommonResponse } from "../../proto/68";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";

type Counter = "wc" | "cwc" | "pcwc";
type Detail = SlotRecord["bd"][number] & {
  gd: Pick<SlotCommonResponse, Counter | "rl" | "blb" | "itw" | "ist" | "tw">;
};
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };

// 所有采集文件的请求档位相同；历史只提供停轴、外部编号、时间及断点钱包基线。
const request = HipHopPandaBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, btt: 2, wk: "0_C" });
const logic = new Logic();
/** 固定取随机区间末端，普通旋转不播放预告演出。 */
const lastStop = (n: number) => n - 1;

class LogicTest extends Logic {
  private readonly boards: number[][];
  private index = 0;

  /** 只登记本局按顺序到达的盘面，不接收历史状态或派奖。 */
  constructor(boards: number[][]) {
    super();
    this.boards = boards;
  }

  /** 每把消费一张盘面，是否需要下一把由正式整局逻辑决定。 */
  protected override genSymbol() {
    assert.ok(this.index < this.boards.length, "缺少下一把重转盘面");
    return this.boards[this.index++];
  }
}

/** 缺页前的累计量不可知，首次重置前按增量比较；偏移只用于断言，不进入游戏状态。 */
function compareRecord(
  actual: Detail,
  expected: Detail,
  unknown: Map<Counter, number | undefined>,
  label: string,
) {
  const { gd, ...outer } = expected;
  const observed = { ...gd };
  assertSameFields(actual.gd, gd, `${label}.gd`);
  for (const [key, offset] of unknown) {
    if (key === "wc" ? !actual.gd.itw : actual.gd.tw === 0) {
      unknown.delete(key);
      continue;
    }
    if (offset === undefined) {
      assert.ok(Number.isSafeInteger(gd[key]) && gd[key] >= actual.gd[key], `${label} ${key}`);
      unknown.set(key, gd[key] - actual.gd[key]);
    }
    observed[key] -= unknown.get(key)!;
  }
  // 客户端 isShowTease 是独立随机演出，同一普通盘面有两种取值。重转则可逐字段精确核对。
  if (actual.gd.itw && observed.ist !== actual.gd.ist) {
    const { ist, ...expectedSpin } = observed;
    const { ist: shown, ...actualSpin } = actual.gd;
    assert.equal(ist, true, label);
    assert.equal(shown, false, label);
    assertExact({ ...actual, gd: actualSpin }, { ...outer, gd: expectedSpin }, label);
  } else {
    assertExact(actual, { ...outer, gd: observed }, label);
  }
}

/** 从旧到新预生成整局；局间只保存正式响应的 protobuf 检查点。 */
async function replay() {
  const dir = new URL("../../../testData/", import.meta.url);
  const names = readdirSync(dir).filter((name) => /^68-.*\.json$/.test(name));
  assert.ok(names.length > 0, "未发现 68 的历史样本");
  const ids = new Set<string>();
  const store = new MemoryStore();
  let paid = 0, features = 0, gaps = 0;
  try {
    for (const name of names) {
      const { groups, counts }: { groups: Group[]; counts: { groups: number; bets: number } } =
        JSON.parse(readFileSync(new URL(name, dir), "utf8"));
      const unknown = new Map<Counter, number | undefined>();
      let lastTime: number | undefined;
      let bets = 0;
      for (const group of groups.reverse()) {
        const { bd, ...header } = group;
        const label = `${name} sid=${group.tid}`;
        // 连续样本的间隔不超过 22 秒，抓取缺页处均超过两分钟。不能按余额差异重置来掩盖错账。
        const gap = lastTime !== undefined && group.bt - lastTime > 120_000;
        if (gap) gaps++;
        const cents = Math.round(bd[0].gd.blb * 100);
        if (gap || (lastTime === undefined && cents !== 10_000_000)) {
          unknown.set("wc", undefined);
          unknown.set("cwc", undefined);
          unknown.set("pcwc", undefined);
        }
        await store.locked(name, async (raw, save) => {
          const previous = raw && !gap
            ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64"))
            : logic.gameInfo(cents);
          const game = new LogicTest(bd.map(({ gd }) => gd.rl));
          let index = 0;
          const plan = generateRound(
            game, { ...request, id: previous.sid }, previous, Math.round(previous.bl * 100), bd[0].bt,
            () => {
              assert.ok(index < bd.length, `${label} 意外的额外重转`);
              return bd[index++].tid;
            },
            lastStop,
          );
          const { spins, debit, reserve } = plan;
          assert.equal(spins.length, bd.length, label);
          const first = spins[0];
          const total = first.payout + reserve;
          assertExact({
            tid: first.state.sid, gid: config.id, cc: "PGC", bt: first.bt,
            gtba: debit / 100, gtwa: total / 100, gtwla: (total - debit) / 100,
            ge: game.events(first.state, spins.length), mgcc: 0, fscc: 0,
          }, header, label);
          for (const [i, { state, payout }] of spins.entries()) {
            const record = bd[i];
            const spinLabel = `${name} sid=${record.tid}`;
            assert.ok(!ids.has(record.tid), spinLabel);
            ids.add(record.tid);
            assert.equal(state.psid, group.tid, spinLabel);
            assert.equal(state.tw, payout / 100, spinLabel);
            assert.equal(game.complete(state), i === bd.length - 1, spinLabel);
            compareRecord(game.genRecord(state, record.bt), record, unknown, spinLabel);
          }
          const last = spins.at(-1)!.state;
          await save(Buffer.from(SlotCommonResponse.toBinary(last)).toString("base64"));
          if (spins.length > 1) features++;
          paid++;
          bets += spins.length;
        });
        lastTime = bd.at(-1)!.bt;
      }
      assertExact({ groups: groups.length, bets }, counts, name);
    }
  } finally {
    await store.close();
  }
  console.log({ files: names.length, paid, features, respins: ids.size - paid, spins: ids.size, gaps });
}

/** 用固定随机源覆盖全部档位、自然百搭、独立演出和满屏最高奖。 */
function checkStakes() {
  const initial = logic.gameInfo(10_000_000);
  assert.ok(initial.ci);
  assert.deepStrictEqual(initial.ci.cs, [0.03, 0.1, 0.3, 0.9]);
  assert.deepStrictEqual(initial.ci.ml, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const cs of initial.ci.cs) {
    for (const ml of initial.ci.ml) {
      const bet = { ...request, cs, ml };
      const accepted = logic.accept(bet, initial);
      assert.equal(accepted.debit, Math.round(cs * 100) * ml * 5);
      const normal = accepted.draw("1", 0, lastStop);
      assert.deepStrictEqual(normal, accepted.draw("1", 0, lastStop));
      assert.equal(normal.state.st, 1);
      assert.equal(normal.state.nst, 1);
      const max = new LogicTest([Array<number>(9).fill(0)]).accept(bet, initial).draw("2", 0, lastStop);
      assert.equal(max.payout, accepted.debit * 1000);
      assert.equal(max.state.gwt, 4);
      assert.equal(max.state.nst, 1);
      assert.deepStrictEqual(Object.values(max.state.lw), Array(5).fill(max.payout / 500));
    }
  }
  for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }]) {
    assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
  }
  const natural = [2, 2, 5, 0, 0, 0, 3, 4, 6];
  const plain = new LogicTest([natural]).accept(request, initial).draw("1", 0, lastStop);
  const teased = new LogicTest([natural]).accept(request, initial).draw("1", 0, () => 0);
  assert.equal(plain.state.wc, 3);
  assert.equal(plain.state.nst, 1);
  assert.equal(plain.state.ist, false);
  assert.deepStrictEqual({ ...teased.state }, { ...plain.state, ist: true });
  const wild = new LogicTest([[0, 2, 2, 0, 5, 4, 0, 2, 2]]);
  const result = wild.accept(request, initial).draw("1", 0, lastStop);
  assert.equal(result.state.rwsp, '{"2":300.0}');
  assert.equal(result.payout, 18000);
}

/** 验证整局预占、前驱防重、重转锁档、首次中奖结束及跨协议恢复。 */
function checkRespin() {
  const initial = logic.gameInfo(300);
  const entry = logic.accept(request, initial).draw("1", 0, () => 0).state;
  assert.equal(entry.nst, 4);
  assert.equal(entry.wc, 0);
  assert.throws(() => logic.accept(request, entry), /STALE_SPIN/);
  for (const change of [{ cs: 0.1 }, { ml: 1 }]) {
    assert.throws(() => logic.accept({ ...request, id: entry.sid, ...change }, entry), /FREE_STAKE_LOCKED/);
  }
  const next = logic.accept({ ...request, id: entry.sid }, entry);
  assert.equal(next.debit, 0);
  const max = next.draw("2", 0, () => 0);
  assert.equal(max.payout, 300_000);
  assert.equal(max.state.psid, "1");
  assert.equal(max.state.nst, 1);
  assert.equal(max.state.tb, 0);
  assert.equal(max.state.tbb, 3);
  assert.equal(max.state.bl, 3000);
  assert.deepStrictEqual(logic.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(max.state)), 1),
    logic.genRecord(max.state, 1));
  const boards = new LogicTest([
    [2, 2, 2, 0, 0, 0, 5, 5, 5],
    [1, 1, 1, 0, 0, 0, 5, 5, 5],
    [3, 3, 3, 0, 0, 0, 3, 3, 3],
  ]);
  let sid = 0;
  const plan = generateRound(boards, request, initial, 300, 1, () => String(++sid), lastStop);
  assert.deepStrictEqual(plan.spins.map(({ state: s }) => [s.st, s.nst, s.tb, s.tw, s.fstc[4]]), [
    [1, 4, 3, 0, undefined], [4, 4, 0, 0, 1], [4, 1, 0, 90, 2],
  ]);
  assert.equal(plan.debit, 300);
  assert.equal(plan.reserve, 9000);
  assert.throws(() => generateRound(logic, request, initial, 299, 1, () => "1", lastStop), /INSUFFICIENT_BALANCE/);
}

checkStakes();
checkRespin();
await replay();
