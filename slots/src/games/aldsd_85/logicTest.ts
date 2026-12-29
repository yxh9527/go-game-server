import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import {
  GeniesWishesBetRequest,
  SlotCommonResponse,
  type GeniesWishesFreeSpin,
} from "../../proto/85";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";

const bet = GeniesWishesBetRequest.create({ id: "0", cs: 0.3, ml: 2, wk: "0_C", pf: 2, btt: 2 });
const noRandom = (): never => assert.fail("回放期间出现未记录的抽取");

class LogicTest extends Logic {
  private readonly board: number[];

  /** 仅注入一张停轴盘，保留原始记录供最终对比。 */
  constructor(board: number[]) {
    super();
    this.board = board;
  }

  /** 正式逻辑会在停轴后覆盖移动百搭。 */
  protected override genSymbol() {
    return this.board.slice();
  }

  /** 缺失选择把时从所选模式起算可见区间的增量，不导入前序次数、中奖或余额变化。 */
  fragment(ft: number, psid: string, sid: string, balance: number, prior?: SlotCommonResponse) {
    return this.drawFree(
      bet,
      prior?.fs ?? this.startFeature(ft),
      psid,
      sid,
      balance,
      noRandom,
      prior,
    );
  }
}

// 只声明回放需要读取的历史字段，其余字段保留原值参与整条深比较。
type Detail = SlotRecord["bd"][number] & {
  gd: Pick<
    SlotCommonResponse,
    "rl" | "st" | "nst" | "blb" | "bl" | "aw" | "cwc" | "hashr" | "tbb"
  > & {
    fstc: SlotCommonResponse["fstc"] | null;
    fs: (Pick<GeniesWishesFreeSpin, "ft" | "ts" | "s" | "aw"> & { nswp: number[] | null }) | null;
  };
};
interface Group extends SlotRecord {
  bd: Detail[];
}

/** 对缺头免费片段核对绝对余额、整局累计、轮次一致性和可见区间的各项增量。 */
function checkFragment(actual: Detail[], group: Group, before: number, name: string) {
  const first = group.bd[0].gd;
  const last = actual.at(-1)!.gd.fs!;
  for (const [index, row] of actual.entries()) {
    const expected = group.bd[index];
    const label = `${name} sid=${expected.tid}`;
    const gd = expected.gd,
      fs = gd.fs!;
    assertSameFields(row.gd, gd, `${label}.gd`);
    assertSameFields(row.gd.fs, fs, `${label}.gd.fs`);
    const turn = gd.fstc![config.free];
    assert.equal(turn, fs.ts - fs.s, label);
    assert.equal(turn, first.fstc![config.free] + index, label);
    assert.equal(gd.hashr.split(":")[0], String(turn + 1), label);
    assert.equal(row.gd.hashr.split(":")[0], String(row.gd.fstc![21] + 1), label);
    assert.ok(fs.aw >= row.gd.fs!.aw && fs.aw <= gd.aw, label);
    assert.ok(fs.ts >= row.gd.fs!.ts && gd.cwc >= row.gd.cwc, label);
    if (!index && fs.ft === config.moving) {
      // 第一轴的来源未知，最右轴的百搭则不可能来自右侧移入。
      const wilds = row.gd.fs!.nswp ?? [];
      const fresh = fs.nswp ?? [];
      assertExact(
        fresh,
        wilds.filter((pos) => fresh.includes(pos)),
        label,
      );
      assertExact(
        fresh.filter((pos) => pos >= 12),
        wilds.filter((pos) => pos >= 12),
        label,
      );
    }
    assert.equal(fs.s, row.gd.fs!.s - last.s, label);
    assert.equal(gd.nst, index === actual.length - 1 ? config.base : config.free, label);
    assert.equal(
      Math.round(gd.aw * 100),
      Math.round(gd.bl * 100) - before + Math.round(row.gd.tbb * 100),
      label,
    );
    // 前缀中累计加转、免费奖金和连赢不可知。只比较相对首行的变化。
    const relative = (item: Detail, origin: Detail) => {
      const { aw, fs, fstc, hashr, nst, cwc, ...rest } = item.gd;
      const { aw: freeWin, ts, s, nswp, ...feature } = fs!;
      const unknownStreak = actual[0].gd.cwc > 0 && actual[index].gd.cwc === index + 1;
      return {
        ...item,
        gd: {
          ...rest,
          cwc: unknownStreak ? cwc - origin.gd.cwc : cwc,
          fstc: { ...fstc, 21: fstc![21] - origin.gd.fstc![21] },
          hashr: hashr.slice(hashr.indexOf(":") + 1),
          fs: {
            ...feature,
            // 第一张盘上无法区分新落下和从上一把移入的百搭。
            nswp: index || feature.ft !== config.moving ? nswp : undefined,
            ts: ts - origin.gd.fs!.ts,
            aw: Math.round(freeWin * 100) - Math.round(origin.gd.fs!.aw * 100),
          },
        },
      };
    };
    assertExact(relative(row, actual[0]), relative(expected, group.bd[0]), label);
  }
}

const directory = new URL("../../../testData/", import.meta.url);
const files = readdirSync(directory)
  .filter((name) => /^85-.*\.json$/.test(name))
  .sort();
assert.ok(files.length);
const ids = new Set<string>();
const store = new MemoryStore();
const totals = {
  files: files.length,
  groups: 0,
  paid: 0,
  selections: 0,
  free: 0,
  missingHead: 0,
  missingTail: 0,
};
for (const name of files) {
  const data: { gid: string; counts: { groups: number; bets: number }; groups: Group[] } =
    JSON.parse(readFileSync(new URL(name, directory), "utf8"));
  assert.equal(data.gid, String(config.id), name);
  assert.equal(data.groups.length, data.counts.groups, name);
  const start = ids.size;
  let wallet = 10_000_000;
  let unknownStreak = false;
  let streakOffset: number | undefined;
  for (const group of data.groups.reverse()) {
    const head = group.bd[0],
      label = `${name} sid=${head.tid}`;
    const missing = head.tid !== group.tid;
    const fragment = missing && head.gd.st === config.free;
    const before = wallet;
    const actual: Detail[] = [];
    let firstState: SlotCommonResponse | undefined;
    let prior = await store.locked(name, async (raw) =>
      raw ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64")) : undefined,
    );
    if (missing) {
      totals.missingHead++;
      assert.ok(group.bt <= head.bt, label);
      if (fragment) {
        prior = undefined;
        wallet = Math.round(head.gd.blb * 100);
      } else {
        // 选择响应展示原触发盘，可从前一局的钱包独立恢复缺失的主旋转。
        assert.equal(head.gd.st, config.selection, label);
        const trigger = new LogicTest(head.gd.rl);
        const previous = prior ?? trigger.gameInfo(wallet);
        const accepted = trigger.accept({ ...bet, id: previous.sid }, previous);
        prior = accepted.draw(group.tid, wallet - accepted.debit, noRandom).state;
        assert.equal(prior.nst, config.selection, label);
        wallet = Math.round(prior.bl * 100);
      }
    } else {
      assert.equal(group.bt, head.bt, label);
      if (!prior && unknownStreak) wallet = Math.round(head.gd.blb * 100);
    }
    let debit = 0,
      credited = 0;
    for (const record of group.bd) {
      const { gd, tid, bt } = record;
      const where = `${name} sid=${tid}`;
      assert.ok(!ids.has(tid), where);
      ids.add(tid);
      const logic = new LogicTest(gd.rl);
      let result: { state: SlotCommonResponse; payout: number };
      let cost = 0;
      if (fragment) {
        result = logic.fragment(head.gd.fs!.ft, group.tid, tid, wallet, prior);
      } else {
        prior ??= logic.gameInfo(wallet);
        // ft 只在选择把作为玩家操作 uft 传入。后续各把使用正式逻辑保存的模式。
        const uft = prior.nst === config.selection ? gd.fs!.ft : 0;
        const accepted = logic.accept({ ...bet, id: prior.sid, uft }, prior);
        cost = accepted.debit;
        result = accepted.draw(tid, wallet - cost, noRandom);
      }
      const { state, payout } = result;
      assert.equal(state.psid, group.tid, where);
      firstState ??= state;
      const row = logic.genRecord(state, bt);
      if (!payout) unknownStreak = false;
      if (fragment) {
        actual.push(row);
      } else if (unknownStreak) {
        // 缺尾后的首个连赢序列无法恢复起点，付费连赢 pcwc 仍从零核对。
        assertSameFields(row.gd, gd, `${where}.gd`);
        const { cwc: value, ...computed } = row.gd;
        const { cwc: captured, ...expected } = gd;
        streakOffset ??= captured - value;
        assert.ok(streakOffset >= 0, where);
        assert.equal(captured - value, streakOffset, where);
        assertExact({ ...row, gd: computed }, { ...record, gd: expected }, where);
      } else {
        assertExact(row, record, where);
      }
      debit += cost;
      credited += payout;
      wallet += payout - cost;
      assert.equal(wallet, Math.round(record.bl * 100), where);
      if (state.st === config.base) totals.paid++;
      else if (state.st === config.selection) totals.selections++;
      else totals.free++;
      prior = state;
    }
    if (fragment) checkFragment(actual, group, before, name);
    const { bd, bt, tid, ...summary } = group;
    assertExact(
      {
        gid: config.id,
        cc: "PGC",
        gtba: debit / 100,
        gtwa: credited / 100,
        gtwla: (credited - debit) / 100,
        ge: new Logic().events(firstState!, bd.length),
        mgcc: 0,
        fscc: 0,
      },
      summary,
      label,
    );
    if (fragment) {
      // 片段末尾已经结清，局内相对计数不能用作下一局的完整检查点。
      prior = undefined;
    } else if (prior!.nst !== config.base) {
      totals.missingTail++;
      prior = undefined;
      unknownStreak = true;
      streakOffset = undefined;
    }
    const checkpoint = prior
      ? Buffer.from(SlotCommonResponse.toBinary(prior)).toString("base64")
      : null;
    await store.locked(name, (_, save) => save(checkpoint));
    totals.groups++;
  }
  assert.equal(ids.size - start, data.counts.bets, name);
}
await store.close();

const logic = new Logic();
const initial = logic.gameInfo(10_000_000);
const lastTicket = (n: number) => n - 1;
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = logic.accept({ ...bet, ml, cs: c / 100 }, initial);
    assert.equal(accepted.debit, 25 * c * ml);
    const result = accepted.draw("1", 0, lastTicket);
    assert.equal(result.payout, 243 * 1250 * c * ml);
    assert.equal(result.state.gwt, 4);
    assert.deepStrictEqual(result.state.twf?.swc, [1, 1, 1, 1, 1]);
    assert.deepStrictEqual(accepted.draw("1", 0, lastTicket), result);
  }
}
for (const change of [
  { cs: 0 },
  { cs: NaN },
  { cs: 0.30001 },
  { ml: 0 },
  { ml: 11 },
  { ml: 1.5 },
]) {
  assert.throws(() => logic.accept({ ...bet, ...change }, initial), /INVALID_STAKE/);
}
const ordinary = logic.accept(bet, initial).draw("1", 0, (n) => Math.floor(n / 2));
assert.equal(ordinary.state.twf!.wm, 2);
assert.equal(ordinary.state.tb, 15);
assert.equal(ordinary.state.bl, ordinary.payout / 100);
assert.deepStrictEqual(logic.gameInfo(5000, ordinary.state).rl, ordinary.state.rl);
assert.equal(logic.gameInfo(5000, ordinary.state).ci!.bl, 50);
const trigger = new LogicTest([1, 2, 3, 1, 4, 5, 1, 6, 7, 1, 8, 9, 1, 10, 11]);
const first = trigger.accept(bet, initial).draw("1", 0, noRandom).state;
assert.equal(first.tw, 3000);
assert.equal(first.nst, 3);
assert.throws(() => logic.accept(bet, first), /STALE_SPIN/);
const choice = { ...bet, id: first.sid };
for (const uft of [-1, 3, 0.5, NaN]) {
  assert.throws(() => logic.accept({ ...choice, uft }, first), /INVALID_CHOICE/);
}
assert.throws(() => logic.accept({ ...choice, ml: 3 }, first), /FREE_STAKE_LOCKED/);
let seed = 85001,
  serial = 1;
const random = (n: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * n);
};
const plan = logic.prepareChoices(first, 1000, () => String(++serial), random);
assert.throws(() => logic.selectChoice(first, plan, 30_999), /CHOICE_PENDING/);
const timeout = logic.selectChoice(first, plan, 31_000);
assert.deepStrictEqual(logic.selectChoice(first, plan, 31_001), timeout);
assert.equal(timeout.spins[0].state.fs!.ft, plan.automatic);
for (const [uft, count] of [12, 8, 5].entries()) {
  const branch = logic.selectChoice(first, plan, 30_999, { ...choice, uft });
  const selected = branch.spins[0].state;
  assert.equal(selected.fs!.s, count);
  assert.equal(selected.fs!.ft, uft);
  assert.equal(selected.tw, 0);
  assert.equal(branch.payout + branch.refund, plan.reserve);
  assert.equal(
    branch.spins.reduce((sum, spin) => sum + spin.payout, 0),
    branch.payout,
  );
  assert.throws(
    () => logic.accept({ ...bet, id: selected.sid, cs: 0.9 }, selected),
    /FREE_STAKE_LOCKED/,
  );
  for (const { state } of branch.spins) {
    assert.equal(state.psid, first.sid);
    assert.equal(state.tb, 0);
    if (uft === 0 && state.st === 21) assert.ok(state.rl.every((symbol) => symbol < 8));
    const restored = SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(state));
    assert.deepStrictEqual(logic.genRecord(restored, 0), logic.genRecord(state, 0));
  }
  assert.ok(logic.complete(branch.spins.at(-1)!.state));
}
assert.equal(plan.reserve, Math.max(...plan.branches.map((branch) => branch.payout)));
const moving = plan.branches[1].spins[0].state;
const landed = new LogicTest([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 0, 3, 4]);
const moved = landed.accept({ ...bet, id: moving.sid }, moving).draw("a", 0, noRandom).state;
// 固定无百搭盘面，独立于配置初盘面验证上一把移动百搭的落点。
const next = new LogicTest([8, 5, 11, 9, 10, 6, 11, 10, 12, 4, 11, 5, 4, 10, 8])
  .accept({ ...bet, id: "a" }, moved)
  .draw("b", 0, noRandom).state;
assert.equal(next.rl[9], 0);
assert.deepStrictEqual(next.fs!.swp, [6]);
assert.deepStrictEqual(next.fs!.nswp, []);
assert.throws(() => logic.accept({ ...bet, id: "b", uft: 2 }, next), /INVALID_CHOICE/);
const added = new LogicTest([1, 2, 3, 4, 2, 5, 6, 2, 7, 8, 9, 10, 11, 12, 13]);
let growing = plan.branches[2].spins[0].state;
for (let i = 1; i <= 21; i++) {
  growing = added
    .accept({ ...bet, id: growing.sid }, growing)
    .draw(String(++serial), 0, noRandom).state;
  assert.equal(growing.fs!.s, 5);
  assert.equal(growing.fs!.as, 1);
  assert.equal(growing.fs!.m!.Value, Math.min(5 * i, 100));
}
assert.equal(growing.tw, 1500);
console.log({ ...totals, spins: ids.size });
