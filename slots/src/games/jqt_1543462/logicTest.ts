import assert from "node:assert/strict";
import { assertExact } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { generateRound } from "../../core/round";
import { FortuneRabbitBetRequest, SlotCommonResponse } from "../../proto/1543462";
import type { SlotRecord } from "../../rpc/types";
import { config } from "./config";
import { Logic } from "./logic";
import { faceCents, type Board } from "./utils";

const request = FortuneRabbitBetRequest.create({ id: "0", cs: 0.3, ml: 2, wk: "0_C", pf: 2, btt: 2 });
const game = new Logic();
const initial = game.gameInfo(10_000_000);
/** 固定取上界前一档，主转走普通盘。 */
const normal = (n: number) => n - 1;
/** 固定取下界，主转触发财富模式。 */
const feature = () => 0;

type Row = SlotRecord["bd"][number] & { gd: Pick<SlotCommonResponse, "orl" | "cpf" | "ift"> };
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };
interface Capture {
  gid: string;
  counts: { groups: number; bets: number };
  groups: Group[];
}

// 五份试玩均为同一档位。8 只是奖金格占位符，客户端用 blockValue 显示格上印面，
// 不足五格也有印面。只将印面识别成图案编号，不读 m、cptw、中奖位置或状态。
const bet = game.accept(request, initial).debit;
const faceIndex = new Map(config.cashHalves.map((_, i) => [faceCents(bet, i) / 100, i]));

/** 按原始停轴顺序读出图案，位置、倍率和奖金金额由正式逻辑重新生成。 */
function boardOf({ orl, cpf }: Row["gd"], label: string): Board {
  const faces = Object.values(cpf).map(({ bv }) => {
    const index = faceIndex.get(bv);
    assert.ok(index !== undefined, `${label} 未知奖金图案 ${bv}`);
    return index;
  });
  assert.equal(faces.length, orl.filter((symbol) => symbol === config.prize).length, label);
  return { rl: [...orl], faces };
}

class LogicTest extends Logic {
  private cursor = 0;
  private readonly boards: readonly Board[];
  private readonly label: string;

  /** 每个候选只持有本局按顺序排列的原始盘面。 */
  constructor(boards: readonly Board[], label: string) {
    super();
    this.boards = boards;
    this.label = label;
  }

  /** 只替换随机停轴；一把消耗一张盘面，不能从历史补状态。 */
  protected override genSymbol(): Board {
    const board = this.boards[this.cursor++];
    assert.ok(board, `${this.label} 生成了多余旋转`);
    return board;
  }
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^1543462-.*\.json$/.test(name)).sort();
assert.ok(files.length, "没有找到金钱兔样本");
const store = new MemoryStore();
const ids = new Set<string>();
let paid = 0, features = 0, teasers = 0, debit = 0, payout = 0;
for (const name of files) {
  const capture: Capture = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(capture.gid, String(config.id), name);
  const start = ids.size;
  for (const group of capture.groups.reverse()) {
    const label = `${name} sid=${group.tid}`;
    const previous = await store.locked(name, async (raw) => raw
      ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64"))
      : initial);
    const input = { ...request, id: previous.sid };
    const boards = group.bd.map(({ gd, tid }) => boardOf(gd, `${name} sid=${tid}`));
    const logic = new LogicTest(boards, label);
    const cents = Math.round(previous.bl * 100);
    // 空格 1 仅出现在财富盘。本批样本所有财富首盘均有空格，不使用 iff、fs 或局长判定。
    const fortune = boards[0].rl.includes(config.empty);
    let index = 0;
    const plan = generateRound(logic, input, previous, cents, group.bd[0].bt, () => {
      const row = group.bd[index++];
      assert.ok(row, `${label} 缺少下一把编号`);
      return row.tid;
    }, fortune ? feature : normal);
    assert.equal(plan.spins.length, group.bd.length, label);
    const first = plan.spins[0];
    const bd = plan.spins.map(({ state, payout: win }, i) => {
      const row = group.bd[i];
      const where = `${name} sid=${row.tid}`;
      assert.ok(!ids.has(row.tid), where);
      ids.add(row.tid);
      assert.equal(state.psid, group.tid, where);
      assert.equal(logic.complete(state), i === group.bd.length - 1, where);
      assert.equal(state.tw, win / 100, where);
      const record = logic.genRecord(state, row.bt);
      if (!fortune) {
        // 相同停轴可有两种独立预告。固定随机源分别生成，先验证只有 ift 不同，
        // 再对拍整条记录。预期值不传入 draw，也不参与下一把状态选择。
        const preview = new LogicTest(boards, where);
        const accepted = preview.accept(input, previous);
        const other = accepted.draw(row.tid, cents - accepted.debit, () => config.frequencies.feature);
        assert.equal(other.payout, win, where);
        assert.equal(state.ift, false, where);
        assertExact({ ...other.state }, { ...state, ift: true }, where);
        if (row.gd.ift) {
          teasers++;
          const teased = preview.genRecord(other.state, row.bt);
          assertExact(teased, row, where);
          return teased;
        }
      }
      assertExact(record, row, where);
      return record;
    });
    const total = first.payout + plan.reserve;
    assertExact({
      tid: first.state.sid, gid: config.id, cc: "PGC", bt: first.bt,
      gtba: plan.debit / 100, gtwa: total / 100, gtwla: (total - plan.debit) / 100,
      ge: logic.events(first.state, bd.length), mgcc: 0, fscc: 0, bd,
    }, group, label);
    const last = plan.spins.at(-1)!.state;
    assert.equal(last.aw, total / 100, label);
    assert.equal(last.bl, (cents - plan.debit + total) / 100, label);
    const saved = Buffer.from(SlotCommonResponse.toBinary(last)).toString("base64");
    await store.locked(name, (_, save) => save(saved));
    paid++;
    if (first.state.fs) features++;
    debit += plan.debit;
    payout += total;
  }
  assertExact({ groups: capture.groups.length, bets: ids.size - start }, capture.counts, name);
}
await store.close();

assert.deepStrictEqual(initial.ci?.cs, [0.03, 0.1, 0.3, 0.9]);
assert.equal(initial.ci?.mxl, 10);
assert.equal(initial.ci?.maxwm?.Value, 5000);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const accepted = game.accept({ ...request, cs: coin / 100, ml }, initial);
    assert.equal(accepted.debit, coin * ml * 10);
    // 全部抽到最高印面，普通盘恰好达到上限；十个奖金图案本身不会开启财富旋转。
    const result = accepted.draw("1", 0, normal);
    assert.equal(result.payout, accepted.debit * 5000);
    assert.equal(result.state.imw, true);
    assert.equal(result.state.fs, undefined);
    assert.equal(result.state.gwt, 4);
    assert.equal(result.state.cpf[10].m, 500);
    assert.ok(game.complete(result.state));
    assert.deepStrictEqual(accepted.draw("1", 0, normal), result);
  }
}
for (const change of [{ cs: 0 }, { cs: NaN }, { cs: 0.30001 }, { ml: 0 }, { ml: 11 }, { ml: 1.5 }]) {
  assert.throws(() => game.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(() => generateRound(game, request, initial, bet - 1, 0,
  () => assert.fail("余额不足不能分配局号"), () => assert.fail("余额不足不能开奖")), /INSUFFICIENT_BALANCE/);

// 三百搭只计最高线奖，两个百搭不能替代奖金；四格即使有高面值也不派现金奖。
const wild = new LogicTest([{
  rl: [0, 8, 8, 99, 0, 8, 7, 6, 0, 8, 4, 99], faces: [9, 9, 9, 9],
}], "百搭").accept(request, initial).draw("1", 0, normal);
assert.equal(wild.state.rwsp, '{"1":200.0}');
assert.equal(wild.payout, 12_000);
assert.equal(wild.state.cptw, 0);
assert.deepStrictEqual(wild.state.wp[1].Value, [0, 4, 8]);

// 最低档的半注为 15 分，五格派现与第十线同时计奖。
const mixed = new LogicTest([{
  rl: [5, 5, 7, 99, 8, 8, 8, 7, 8, 8, 7, 99], faces: [0, 0, 0, 0, 0],
}], "线奖和现金奖").accept({ ...request, cs: 0.03, ml: 1 }, initial).draw("1", 0, normal);
assert.equal(mixed.state.cptw, 0.75);
assert.equal(mixed.state.lw[10], 0.06);
assert.equal(mixed.payout, 81);
assert.deepStrictEqual(game.genRecord(SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(mixed.state)), 1),
  game.genRecord(mixed.state, 1));

// 付费触发把即第一次财富旋转，之后七把锁档且不再扣款。
let serial = 0;
const plan = generateRound(game, request, initial, bet, 0, () => String(++serial), feature);
assert.equal(plan.spins.length, 8);
assert.equal(plan.reserve, 0);
const trigger = plan.spins[0].state;
assert.equal(trigger.fs?.s, 7);
assert.deepStrictEqual(game.events(trigger, 1), [2, 11]);
assert.deepStrictEqual(game.events(trigger, 8), [1, 2, 11]);
assert.throws(() => game.accept(request, trigger), /STALE_SPIN/);
for (const change of [{ cs: 0.1 }, { ml: 1 }]) {
  assert.throws(() => game.accept({ ...request, id: trigger.sid, ...change }, trigger), /FREE_STAKE_LOCKED/);
}
for (const [i, { state }] of plan.spins.entries()) {
  assert.equal(state.psid, trigger.sid);
  assert.equal(state.fs?.s, 7 - i);
  assert.equal(state.tb, i ? 0 : 6);
  assert.equal(state.bl, 0);
  assert.equal(game.complete(state), i === 7);
  assert.ok(state.rl.every((x) => x === config.empty || x === config.prize || x === config.padding));
}
const resumed = game.gameInfo(12345, trigger, "PGC");
assert.equal(resumed.bl, 123.45);
assert.equal(resumed.ci?.bl, 123.45);
assert.deepStrictEqual(resumed.rl, trigger.rl);
assert.equal("roundEvents" in resumed, false);

// 首把九个最高印面已付 4500 倍；第二把即使再次中九格也只能预占余下 500 倍。
const high: Board = { rl: [8, 8, 8, 99, 8, 8, 8, 1, 8, 8, 8, 99], faces: Array(9).fill(9) };
const capped = generateRound(new LogicTest([high, high], "累计封顶"), request, initial, bet, 0,
  () => String(++serial), feature);
assert.equal(capped.spins.length, 2);
assert.equal(capped.spins[0].payout, 4500 * bet);
assert.equal(capped.reserve, 500 * bet);
const end = capped.spins[1].state;
assert.equal(end.imw, true);
assert.equal(end.fs?.s, 0);
assert.equal(end.aw, 30000);
assert.equal(end.bl, end.aw);
assert.ok(game.complete(end));
assert.equal(game.accept({ ...request, id: end.sid }, end).debit, bet);
console.log({ files: files.length, spins: ids.size, paid, free: ids.size - paid, features, teasers,
  debit: debit / 100, payout: payout / 100 });
