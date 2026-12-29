import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { generateRound } from "../../core/round";
import { SlotCommonResponse as Spin, WildApe3258BetRequest } from "../../proto/1508783";
import type { SlotRecord } from "../../rpc/types";
import { config, type Stage } from "./config";
import { Logic, type State } from "./logic";
import { hashResult, panel, type Tile } from "./utils";

// BetHistory 是扁平 JSON，不是另一份 wire 类型。只声明回放需要读取的历史字段。
type Row = Omit<SlotRecord["bd"][number], "gd"> & {
  gd: Pick<Spin, "sid" | "psid" | "orl" | "ebb" | "tw" | "ctw" | "np" | "bl" | "blb" | "blab" |
    "aw" | "ssaw" | "gm" | "gwt" | "cwc" | "rsc" | "hashr"> & {
    fs: Spin["fs"] | null;
    fstc: Spin["fstc"] | null;
    rs: (Pick<NonNullable<Spin["rs"]>, "espt" | "esst" | "bweb"> & {
      rns: number[][]; eb: Spin["eb"] | null; es: Record<number, number[]> | null;
    }) | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };
type Layout = Pick<Spin, "orl" | "ebb">;

// 十份样本采用同一档位。盘面只读取判奖前图案与占格、金框，不读取变换后的 rl。
const request = WildApe3258BetRequest.create({ cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2, id: "0" });
const noRandom = (): never => assert.fail("历史回放意外抽取随机数");

class LogicTest extends Logic {
  private readonly layout: Layout;

  /** 每把仅携带原始停轴布局。 */
  constructor(layout: Layout) {
    super();
    this.layout = layout;
  }

  /** 只读取本次空位内的块，编号、幸存块位置和所有补落明细均由正式组盘算法产生。 */
  protected override genSymbol(_st: Stage, column: number, count: number) {
    const col = config.columns[column];
    const tiles: Tile[] = [];
    for (let i = 0; i < count;) {
      const p = col[i];
      const block = Object.values(this.layout.ebb).find((b) => b.fp === p);
      const size = block ? block.lp - p + 1 : 1;
      assert.ok(i + size <= count);
      tiles.push({ symbol: this.layout.orl[p], size, gold: block?.bt === config.gold });
      i += size;
    }
    return tiles;
  }

  /** 缺头的首次连消没有上把，直接从可见块布局判奖。后续补落仍只用重算的幸存块。 */
  fragment(st: Stage, previous: Spin | undefined, sid: string, psid: string, last: boolean) {
    const active = this.layout.orl[config.ape[0]] === config.wild;
    const state = !previous && st === config.cascade
      ? panel(this.layout.orl, this.layout.ebb)
      : this.board(st, active, noRandom, previous);
    const { raw, bet, added } = this.outcome(request, state, st, sid, psid);
    const free = st === config.free || st === config.freeCascade;
    // 六组缺头样本都有结尾，免费尾段是否还有下一把可从可见记录数核对。
    this.advance(state, free, free ? Number(!last) : added);
    return { state, raw, bet, added, free };
  }

  /** 缺失前缀的倍率基数不能重建，只核对金额与倍数、等级、校验串之间的恒等关系。 */
  checkFragment(group: Group, index: number, previous: Spin | undefined, label: string) {
    const row = group.bd[index];
    const { gd } = row;
    const st = (previous?.nst ?? (gd.rs ? config.cascade : config.free)) as Stage;
    const { state, raw, bet, added, free } = this.fragment(st, previous, row.tid, group.tid, index === group.bd.length - 1);
    const before = group.bd[index - 1]?.gd;
    const record = this.genRecord(state, row.bt);
    assertSameFields(record, row, label);
    assertSameFields(record.gd, gd, `${label}.gd`);
    const { gd: actual, bl: _balance, twla: _net, ...header } = record;
    const { gd: _gd, bl: _bl, twla: _twla, ...expectedHeader } = row;
    assertExact(header, expectedHeader, label);
    assert.ok(gd.fstc && gd.fstc[st] > 0, label);
    if (!before) for (const [stage, count] of Object.entries(gd.fstc)) {
      assert.ok([config.cascade, config.free, config.freeCascade].some(s => String(s) === stage), label);
      assert.ok(Number.isSafeInteger(count) && count > 0, label);
    }
    assert.ok(Number.isFinite(gd.blb) && Number.isFinite(gd.aw) && Number.isFinite(gd.ssaw), label);
    const observed = Math.round(row.bl * 100) - Math.round(gd.blb * 100);
    assert.equal(row.twla, observed / 100, label);
    assert.equal(observed, raw * gd.gm, label);
    assert.equal(gd.gwt, this.winTier(observed, bet), label);
    if (before) assert.equal(gd.blb, before.bl, label);
    assert.equal(row.bl, (Math.round(gd.blb * 100) + observed) / 100, label);
    assert.deepStrictEqual([row.tba, gd.blab, gd.bl, gd.np, gd.tw, gd.ctw],
      [0, gd.blb, row.bl, row.twla, row.twla, row.twla], label);
    const turns = Object.values(gd.fstc).reduce((sum, n) => sum + n, 0);
    assert.equal(gd.hashr, hashResult(state, turns, bet, observed), label);
    assert.equal(gd.rsc, free ? 0 : gd.fstc![config.cascade], label);
    if (before) {
      assert.deepStrictEqual(gd.fstc, { ...before.fstc, [st]: (before.fstc![st] ?? 0) + 1 }, label);
      assert.equal(Math.round((gd.aw - before.aw) * 100), observed, label);
      assert.equal(gd.cwc, observed ? before.cwc + 1 : 0, label);
    } else {
      assert.equal(gd.cwc, observed ? gd.rsc + 1 : 0, label);
    }
    if (free) {
      assert.ok(gd.fs, label);
      assertExact(Object.keys(gd.fs).sort(), ["as", "aw", "s", "ts"], `${label}.gd.fs`);
      assert.ok(Number.isFinite(gd.fs.aw) && Number.isSafeInteger(gd.fs.ts) && Number.isSafeInteger(gd.fs.s), label);
      assert.equal(gd.fs.as, added, label);
      assert.equal(gd.fs.ts - gd.fs.s, gd.fstc![config.free], label);
      assert.equal(gd.gm, this.multiplier(true, gd.fstc![config.freeCascade] ?? 0), label);
      assert.equal(Math.round((gd.ssaw - (st === config.freeCascade ? before!.ssaw : 0)) * 100), observed, label);
      if (before?.fs) {
        assert.equal(gd.fs.ts - before.fs.ts, added, label);
        assert.equal(Math.round((gd.fs.aw - before.fs.aw) * 100), observed, label);
      }
    } else {
      assert.equal(gd.gm, this.multiplier(false, gd.rsc), label);
      assert.equal(gd.ssaw, gd.aw, label);
      assert.deepStrictEqual(gd.fs, added ? { aw: 0, ts: added, s: added, as: 0 } : null, label);
    }
    // 上述字段受缺失前缀影响，已单独核对增量。仅第一把缺失前驱的 rs 无法由盘面重建。
    const independent = (detail: Row["gd"]) => {
      const { aw, ssaw, gm, gwt, tw, ctw, np, blb, blab, bl, fs, fstc, cwc, rsc, hashr, rs, ...fields } = detail;
      return previous ? { ...fields, rs } : fields;
    };
    assertExact(independent(actual), independent(gd), `${label}.gd`);
    if (!previous && free) assert.equal(gd.rs, null, label);
    if (!previous && gd.rs) {
      const rs = gd.rs;
      assertExact(Object.keys(rs).sort(), ["bweb", "eb", "es", "espt", "esst", "rns"], `${label}.gd.rs`);
      assert.equal(rs.rns.length, config.columns.length, label);
      assert.equal(rs.es === null, rs.eb === null, label);
      if (rs.eb) assertSameFields(rs.es, rs.eb, `${label}.gd.rs.es`);
      assert.deepStrictEqual(rs.esst, {}, label);
      assert.deepStrictEqual(rs.rns, config.columns.map((col, c) => col.slice(0, rs.rns[c].length).map((p) => state.orl[p])), label);
      for (const [key, move] of Object.entries(rs.espt)) {
        assertExact(Object.keys(move).sort(), ["np", "op"], `${label}.gd.rs.espt.${key}`);
        assertExact(state.esb[+key].Value, move.np, `${label}.gd.rs.espt.${key}.np`);
        assert.equal(move.op.length, move.np.length, label);
      }
      for (const key in rs.eb) {
        assert.deepStrictEqual(rs.eb[+key], state.ebb[+key], label);
        assert.deepStrictEqual(rs.es![+key], state.esb[+key].Value, label);
      }
      for (const [key, block] of Object.entries(rs.bweb)) {
        const old = rs.espt[+key]?.op ?? state.esb[+key].Value;
        assertExact({ fp: old[0], lp: old.at(-1), bt: config.gold, ls: 0 }, block, `${label}.gd.rs.bweb.${key}`);
        assert.equal(state.orl[state.ebb[+key].fp], config.wild, label);
      }
    }
    return { state, observed };
  }
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^1508783-.*\.json$/.test(name));
assert.ok(files.length);
const store = new MemoryStore();
const ids = new Set<string>();
const logic = new Logic();
let paid = 0, full = 0, fragments = 0, missingTail = 0, freeSpins = 0, drops = 0;
for (const file of files) {
  const { groups, counts }: { groups: Group[]; counts: { groups: number; bets: number } } = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  const start = ids.size;
  assert.equal(groups.length, counts.groups, file);
  let gap = false;
  for (const group of groups.reverse()) {
    const firstRow = group.bd[0];
    const fragment = firstRow.tid !== group.tid;
    let previous: State | undefined = await store.locked(file, async (raw) =>
      raw ? Spin.fromBinary(Buffer.from(raw, "base64")) : undefined);
    if (fragment) {
      // 缺失前缀跨越一次付费，开局前钱包与本页首行结余仍可独立核对整局累计。
      const label = `${file} sid=${firstRow.tid}`;
      assert.ok(previous, label);
      const debit = logic.accept({ ...request, id: previous.sid }, previous).debit;
      assert.equal(Math.round((firstRow.bl - previous.bl) * 100) + debit, Math.round(firstRow.gd.aw * 100), label);
      previous = undefined;
      fragments++;
      assert.ok(Number.isSafeInteger(group.bt) && group.bt < firstRow.bt, label);
    } else previous ??= logic.gameInfo(gap ? Math.round(firstRow.gd.blb * 100) : 10_000_000);
    let cost = 0, credit = 0;
    let head: State | undefined;
    let feature = false;
    for (const [index, row] of group.bd.entries()) {
      const { tid, bt, gd } = row;
      const label = `${file} sid=${tid}`;
      assert.ok(!ids.has(tid), label);
      ids.add(tid);
      assert.equal(gd.sid, tid, label);
      assert.equal(gd.psid, group.tid, label);
      const game = new LogicTest({ orl: gd.orl, ebb: gd.ebb });
      if (fragment) {
        const { state, observed } = game.checkFragment(group, index, previous, label);
        previous = state;
        credit += observed;
      } else {
        assert.equal(logic.complete(previous!), index === 0, label);
        const accepted = game.accept({ ...request, id: previous!.sid }, previous!);
        const { state, payout } = accepted.draw(tid, Math.round(previous!.bl * 100) - accepted.debit, noRandom);
        assertExact(game.genRecord(state, bt), row, label);
        head ??= state;
        previous = state;
        cost += accepted.debit;
        credit += payout;
        full++;
      }
      if (previous.st === config.base) paid++;
      else if (previous.st === config.free) freeSpins++;
      else drops++;
      if (previous.st === config.free || previous.nst === config.free) feature = true;
    }
    const { bd, bt, ...summary } = group;
    if (!fragment) assert.equal(bt, firstRow.bt, `${file} sid=${firstRow.tid}`);
    assertExact({
      tid: head?.psid ?? firstRow.gd.psid, gid: config.id, cc: "PGC",
      gtba: cost / 100, gtwa: credit / 100, gtwla: (credit - cost) / 100,
      ge: head ? logic.events(head, bd.length) : feature ? [1, 2, 11] : [1, 11], mgcc: 0, fscc: 0,
    }, summary, `${file} sid=${firstRow.tid}`);
    gap = !logic.complete(previous!);
    if (gap) missingTail++;
    // 缺头组末尾的余额可作为下一局的独立钱包基线，不把缺失的玩法状态写入检查点。
    const checkpoint = gap ? null : Buffer.from(Spin.toBinary(fragment
      ? logic.gameInfo(Math.round(group.bd.at(-1)!.bl * 100)) : previous!)).toString("base64");
    await store.locked(file, (_, save) => save(checkpoint));
  }
  assert.equal(ids.size - start, counts.bets, file);
}
await store.close();

// 用正式随机路径覆盖全部档位和整局生成、同种子重放、余额预检。
const initial = logic.gameInfo(10_000_000);
const crowns = new LogicTest({ orl: Array(36).fill(2), ebb: {} });
assert.equal(initial.ci?.mxl, 20);
assert.equal(initial.ci?.maxwm?.Value, 10000);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const input = { ...request, cs: coin / 100, ml };
    const accepted = logic.accept(input, initial);
    assert.equal(accepted.debit, coin * ml * 20);
    const normal = accepted.draw("1", 0, (n) => n - 1);
    assert.equal(normal.state.snww[12], 256);
    assert.equal(normal.payout, coin * ml * 256 * 4);
    const capped = crowns.accept(input, initial).draw("1", 0, noRandom);
    assert.equal(capped.payout, accepted.debit * 10000);
    assert.equal(capped.state.imw, true);
    assert.ok(logic.complete(capped.state));
  }
}
for (const change of [{ cs: 0 }, { cs: 0.30001 }, { cs: NaN }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }, { fb: 2 }]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(logic, request, initial, 1199, 0, () => "1", noRandom), /INSUFFICIENT_BALANCE/);

/** 固定种子经共享整局生成入口走完所有连消、免费旋转和加转。 */
function round(seed: number) {
  let serial = 0;
  return generateRound(logic, request, initial, 10_000_000, 1, () => String(++serial), (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  });
}
const plan = round(config.id);
assert.deepStrictEqual(round(config.id), plan);
assert.equal(plan.reserve, plan.spins.slice(1).reduce((sum, spin) => sum + spin.payout, 0));
assert.ok(logic.complete(plan.spins.at(-1)!.state));

// 四个夺宝无路奖，触发后再用同盘验证免费加转、档位锁定及前驱校验。
const scatter = new LogicTest({ orl: [1,2,2,2,2,2, 1,3,3,3,3,3, 1,4,99,99,4,4, 1,5,99,99,5,5, 6,6,6,6,6,6, 7,7,7,7,7,7], ebb: {} });
const trigger = scatter.accept(request, initial).draw("1", 0, noRandom).state;
assert.equal(trigger.fs?.s, 10);
assert.throws(() => scatter.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => scatter.accept({ ...request, id: "1", cs: 0.1 }, trigger), /FREE_STAKE_LOCKED/);
const next = scatter.accept({ ...request, id: "1" }, trigger);
assert.equal(next.debit, 0);
const free = next.draw("2", 0, noRandom).state;
assert.deepStrictEqual(free.fs, { aw: 0, ts: 20, s: 19, as: 10 });
assert.equal(free.gm, 2);
assert.equal(free.psid, "1");
assert.deepStrictEqual(logic.genRecord(Spin.fromBinary(Spin.toBinary(free)), 1), logic.genRecord(free, 1));
console.log({ files: files.length, spins: ids.size, paid, freeSpins, drops, full, fragments, missingTail });
