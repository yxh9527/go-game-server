import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readFileSync, readdirSync } from "node:fs";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { DemoWallet } from "../../../../cache/slots/session";
import { generateRound } from "../../core/round";
import { AnubisWrathBetRequest, SlotCommonResponse } from "../../proto/1623475";
import { SlotsRpcDev } from "../../rpc/dev";
import type { SlotRecord } from "../../rpc/types";
import { Rounds } from "../../session/rounds";
import { config } from "./config";
import { Logic, type State } from "./logic";
import { evaluate, roll, winTier, type Board } from "./utils";

const request = AnubisWrathBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2 });
/** 缺少原始盘面时直接失败，禁止回退到随机开盘。 */
const noRandom = (): never => assert.fail("回放请求了未记录的停轴");
// 只声明回放需要单独读取的历史字段，整条 bd（含其余字段）原样交给严格断言。
type Detail = SlotRecord["bd"][number] & {
  gd: Pick<
    State,
    | "sid"
    | "st"
    | "nst"
    | "gm"
    | "psid"
    | "rl"
    | "ttmrl"
    | "pgm"
    | "aw"
    | "hashr"
    | "blb"
    | "blab"
    | "bl"
    | "tbb"
    | "tw"
    | "np"
    | "ctw"
    | "twbm"
    | "ssaw"
    | "cwc"
    | "gwt"
    | "inttmh"
  > & {
    fs: State["fs"] | null;
    fstc: State["fstc"] | null;
    rns: Record<string, number[]> | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Detail[] };
type Stop = Pick<Board, "rl" | "ttmrl">;

class LogicTest extends Logic {
  private readonly stops: readonly Stop[];
  private cursor = 0;

  /** 只接收新盘的主轴和顶轴原始符号；不接收激活标记、倍率、计数器或奖金。 */
  constructor(stops: readonly Stop[]) {
    super();
    this.stops = stops;
  }

  /** 每次只取本次停轴；连消复用正式下落算法，只读取空位处的符号。 */
  protected override genSymbol(st: number, previous?: State) {
    const stop = this.stops[this.cursor++];
    assert.ok(stop, "缺少停轴");
    return roll(st, previous, noRandom, stop);
  }

  /** 缺主转时只以可见盘面划定区间，不读取历史的免费次数、中奖表、倍率和累计奖金。 */
  fragment(psid: string, sid: string, balance: number, refill: Detail["gd"]["rns"]) {
    // 缺头的免费段均留有末把且无加转，每个无路奖的盘面恰好结束一次旋转。
    // 若第一张是主转末跌，由它自己触发完整免费模式，无需估计区间长度。
    let turns = 0;
    if (!refill) {
      for (const { rl } of this.stops) {
        if (!evaluate(rl, 1).total) turns++;
      }
    }
    const board = this.genSymbol(config.free);
    if (refill) {
      for (const [col, symbols] of Object.entries(refill)) {
        const start = Number(col) * 4;
        board.rns[Number(col)] = { Value: board.rl.slice(start, start + symbols.length).reverse() };
      }
    }
    return this.settle(
      request,
      sid,
      balance,
      board,
      refill ? config.cascade : config.free,
      psid,
      undefined,
      turns,
    );
  }
}

/** 缺开头时只比较累计量在可见区间的变化；绝对序号仍须与历史阶段计数一致。 */
function relative(record: Detail, first: Detail, label: string) {
  const { aw, fstc, fs, hashr, ...gd } = record.gd;
  assert.ok(fstc && fs && first.gd.fs && first.gd.fstc, label);
  const [turn, body] = hashr.split(":");
  assert.equal(
    Number(turn),
    Object.values(fstc).reduce((a, b) => a + b, 0),
    label,
  );
  assert.equal(fs.s + (fstc[config.free] ?? 0), fs.ts, label);
  assert.ok(Object.keys(fstc).every((key) => [4, 21, 22].includes(Number(key))), label);
  assert.ok(Object.values(fstc).every((n) => Number.isSafeInteger(n) && n > 0), label);
  const counts: State["fstc"] = {};
  for (const st of [config.cascade, config.free, config.freeCascade]) {
    counts[st] = (fstc[st] ?? 0) - (first.gd.fstc[st] ?? 0);
  }
  return {
    ...record,
    gd: {
      ...gd,
      hashr: body,
      fstc: counts,
      aw: Math.round(aw * 100) - Math.round(first.gd.aw * 100),
      fs: {
        ...fs,
        ts: fs.ts - first.gd.fs.ts,
        aw: Math.round(fs.aw * 100) - Math.round(first.gd.fs.aw * 100),
      },
    },
  };
}

/** 唯一缺主盘的末跌：上把路奖不可求，核对盘面、补位、触发和校验串中独立的部分。 */
function tailPanel(record: Detail) {
  const {
    bl,
    twla,
    gd: { bl: _bl, tw, np, ctw, twbm, ssaw, cwc, gwt, inttmh, hashr, ...gd },
    ...rest
  } = record;
  return { ...rest, gd: { ...gd, hashr: hashr.split("MG#")[0] } };
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^1623475-.*\.json$/.test(name));
assert.ok(files.length);
const ids = new Set<string>();
const store = new MemoryStore();
let paid = 0,
  missingStart = 0,
  missingEnd = 0,
  full = 0;
for (const name of files) {
  const { gid, groups, counts }: {
    gid: string;
    groups: Group[];
    counts: { groups: number; bets: number };
  } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  assert.equal(gid, String(config.id), name);
  assert.equal(groups.length, counts.groups, name);
  const before = ids.size;
  let gap: State | undefined;
  for (const group of groups.reverse()) {
    const head = group.bd[0];
    const fragment = head.tid !== group.tid;
    if (fragment) missingStart++;
    const logic = new LogicTest(group.bd.map(({ gd: { rl, ttmrl } }) => ({ rl, ttmrl })));
    let previous: State | undefined = await store.locked(name, async (raw) =>
      raw ? SlotCommonResponse.fromBinary(Buffer.from(raw, "base64")) : undefined,
    );
    const opening = previous?.bl ?? 100000;
    if (!fragment && !previous)
      previous = logic.gameInfo(gap ? Math.round(head.gd.blb * 100) : 10_000_000);
    let first!: State, baseline!: Detail;
    let cost = 0,
      credited = 0;
    for (const [index, record] of group.bd.entries()) {
      const { tid, bt, gd } = record;
      const label = `${name} sid=${tid}`;
      if (index) {
        const prior = group.bd[index - 1];
        assert.equal(gd.st, prior.gd.nst, label);
        assert.equal(gd.blb, prior.bl, label);
        assert.ok(bt >= prior.bt, label);
      }
      assert.equal(gd.sid, tid, label);
      assert.equal(gd.psid, group.tid, label);
      assert.ok(!ids.has(tid), label);
      ids.add(tid);
      const partialDrop = fragment && !index && !!gd.rns;
      let debit = 0,
        result: { state: State; payout: number };
      if (fragment && !index) {
        result = logic.fragment(group.tid, tid, Math.round(gd.blb * 100), gd.rns);
      } else {
        assert.ok(previous, label);
        const accepted = logic.accept({ ...request, id: previous.sid }, previous);
        debit = accepted.debit;
        const resetWallet = fragment && index === 1 && head.gd.rns;
        result = accepted.draw(
          tid,
          Math.round((resetWallet ? gd.blb : previous.bl) * 100) - debit,
          noRandom,
        );
      }
      const { state, payout } = result;
      const actual = logic.genRecord(state, bt);
      if (fragment || gap) assertSameFields(actual.gd, gd, `${label}.gd`);
      if (!index) {
        first = state;
        baseline = actual;
      }
      if (fragment) {
        const a = relative(actual, baseline, label);
        const b = relative(record, head, label);
        assert.ok(gd.fs && gd.fs.ts >= config.freeSpins, label);
        assert.equal((gd.fs.ts - config.freeSpins) % config.extraSpins, 0, label);
        if (head.gd.rns) assertExact(actual.gd.fs, gd.fs, label);
        if (partialDrop) {
          assertExact(tailPanel(a), tailPanel(b), label);
          // 缺失的路奖不能作为开奖输入。用下一把的期初余额独立核对末跌实际派彩和展示等级。
          const credited = Math.round((group.bd[index + 1].gd.blb - gd.blb) * 100);
          assert.equal(gd.gwt, winTier(credited, Math.round(state.tbb * 100)), label);
          assert.equal(Math.round(gd.twbm * 100) * state.gm, credited, label);
          assert.equal(Object.values(gd.rns!).flat().includes(config.anubis), false, label);
          assert.equal(gd.inttmh, false, label);
          assert.equal(Math.round((gd.ctw + gd.twbm) * 100), Math.round(gd.ssaw * 100), label);
          assert.equal(gd.ssaw, gd.tw, label);
          assert.equal(gd.tw, gd.np, label);
          assert.equal(gd.cwc, 1, label);
          assert.equal(gd.hashr.split("MG#")[1], `${gd.tw}#`, label);
        } else assertExact(a, b, label);
        // 整局累计还可用缺页前钱包与当前钱包的净变动独立核对。
        assert.equal(
          Math.round(gd.aw * 100),
          Math.round((gd.bl - opening) * 100) + Math.round(gd.tbb * 100),
          label,
        );
      } else if (gap && !index && !state.ctw) {
        // 免费尾段可能继续累积倍率，但余额未变则没有新奖，倍率也必须保持。
        assert.ok(gd.pgm >= gap.gm, label);
        if (gap.bl === gd.blb) assert.equal(gd.pgm, gap.gm, label);
        const { pgm: _a, ...a } = actual.gd;
        const { pgm: _b, ...b } = gd;
        assertExact({ ...actual, gd: a }, { ...record, gd: b }, label);
      } else {
        assertExact(actual, record, label);
        full++;
      }
      const win = partialDrop ? Math.round((group.bd[1].gd.blb - gd.blb) * 100) : payout;
      assert.equal(record.bl, gd.bl, label);
      assert.equal(Math.round((gd.blb - gd.blab) * 100), debit, label);
      assert.equal(Math.round((record.bl - gd.blab) * 100), win, label);
      assert.equal(record.twla, (win - debit) / 100, label);
      if (debit) paid++;
      cost += debit;
      credited += win;
      previous = state;
    }
    const label = `${name} sid=${head.tid}`;
    assert.ok(previous, label);
    gap = logic.complete(previous) ? undefined : previous;
    if (gap) missingEnd++;
    const checkpoint = gap
      ? null
      : Buffer.from(SlotCommonResponse.toBinary(previous)).toString("base64");
    await store.locked(name, (_, save) => save(checkpoint));
    const { bd: _bd, bt, ...summary } = group;
    if (fragment) assert.ok(bt < head.bt, label);
    else assert.equal(bt, head.bt, label);
    assertExact(
      {
        tid: first.psid,
        gid: config.id,
        cc: "PGC",
        ge: logic.events(first, group.bd.length),
        gtba: cost / 100,
        gtwa: credited / 100,
        gtwla: (credited - cost) / 100,
        mgcc: 0,
        fscc: 0,
      },
      summary,
      label,
    );
  }
  assert.equal(ids.size - before, counts.bets, name);
}

const logic = new Logic();
const initial = logic.gameInfo(10_000_000);
const miss = [3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7];
const wilds = [2, 3, 4, 5, 0, 7, 8, 9, 0, 11, 12, 10, 6, 6, 6, 6, 7, 7, 7, 7];
const top = [3, 5, 8, 10, 500];
const empty = { rl: miss, ttmrl: top };
const hit = { rl: wilds, ttmrl: top };
const retrigger = { rl: [1, 1, 1, 3, ...miss.slice(4)], ttmrl: top };
const trigger = { rl: [1, 1, 1, 1, ...miss.slice(4)], ttmrl: top };
for (const c of config.coinCents) {
  for (const ml of config.levels) {
    const input = { ...request, cs: c / 100, ml };
    const accepted = logic.accept(input, initial);
    assert.equal(accepted.debit, c * ml * 20);
    const normal = accepted.draw("1", 0, (n) => n - 1);
    assert.deepStrictEqual(normal, accepted.draw("1", 0, (n) => n - 1));
    assert.ok(!normal.state.rl.slice(0, 4).includes(config.wild));
    assert.deepStrictEqual(normal.state.ttmrl, [500, 500, 500, 500, 500]);
    const test = new LogicTest([hit, empty]);
    const active = test.accept(input, initial).draw("1", 0, noRandom).state;
    assert.equal(active.tw, 0);
    assert.equal(active.ctw, (46 * c * ml) / 100);
    assert.deepStrictEqual(active.wp[2].Value, [0, 4, 8]);
    assert.throws(() => test.accept(input, active), /STALE_SPIN/);
    assert.throws(
      () => test.accept({ ...input, id: "1", ml: ml === 1 ? 2 : 1 }, active),
      /FREE_STAKE_LOCKED/,
    );
    const end = test.accept({ ...input, id: "1" }, active).draw("2", 0, noRandom);
    assert.equal(end.payout, 46 * c * ml * 3);
    assert.equal(end.state.gm, 3);
    assert.equal(end.state.nst, config.base);
  }
}
for (const change of [
  { cs: 0 },
  { cs: 0.30001 },
  { cs: NaN },
  { ml: 0 },
  { ml: 11 },
  { ml: 1.5 },
  { fb: 1 },
]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(
  () => generateRound(logic, request, initial, 1199, 0, () => "1", noRandom),
  /INSUFFICIENT_BALANCE/,
);
// 最后一次免费旋转有路奖但没激活新列：不套用累计倍数，末跌结束后才结清。
const plainHit = { rl: [3, 3, 3, 3, 3, 4, 4, 4, 3, 5, 5, 5, ...miss.slice(12)], ttmrl: top };
const lastFree = new LogicTest([retrigger, hit, empty, ...Array(13).fill(empty), plainHit, empty]);
let freeId = 0;
const freePlan = generateRound(lastFree, request, initial, 1200, 0, () => String(++freeId), noRandom);
const beforeDrop = freePlan.spins.at(-2)!.state;
const settled = freePlan.spins.at(-1)!.state;
assert.equal(beforeDrop.fs?.s, 0);
assert.equal(beforeDrop.nst, config.freeCascade);
assert.equal(beforeDrop.tw, 0);
assert.equal(settled.nst, config.base);
assert.equal(settled.gm, 3);
assert.equal(settled.tw, 24);
assert.equal(settled.fs?.aw, 106.8);
assert.equal(freePlan.reserve, 10680);
assert.deepStrictEqual(lastFree.events(freePlan.spins[0].state, 1), [1, 2, 11]);
assert.deepStrictEqual(lastFree.events(freePlan.spins[0].state, freeId), [1, 2, 3, 11]);

// 全取随机下界时每列首格各有一枚夺宝，百搭仅从第二列起出现，连消不重抽顶轴。
const low = logic.accept(request, initial).draw("1", 0, () => 0).state;
assert.deepStrictEqual(low.rl, [1, 2, 2, 2, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
assert.equal(low.sc, 5);
assert.equal(low.nst, config.cascade);
assert.equal(low.fs, undefined);
const drop = logic.accept({ ...request, id: low.sid }, low).draw("2", 0, (n) => Math.floor(n / 2)).state;
assert.deepStrictEqual(drop.ttmrl, low.ttmrl);
assert.equal(drop.sc, 5);
assert.equal(drop.fs?.s, 21);
assert.equal(drop.tw, 21870);

const chain = new LogicTest([
  trigger,
  retrigger,
  hit,
  empty,
  hit,
  empty,
  { rl: Array(20).fill(2), ttmrl: top },
  empty,
]);
let seq = 0;
const plan = generateRound(chain, request, initial, 10_000_000, 0, () => String(++seq), noRandom);
const states = plan.spins.map((s) => s.state);
assert.equal(states[0].fs?.s, 18);
assert.equal(states[1].fs?.as, 15);
assert.equal(states[1].fs?.s, 32);
assert.equal(states[2].fs?.s, 31);
assert.equal(states[3].fs?.s, 31);
assert.equal(states[3].gm, 3);
assert.equal(states[5].gm, 6);
assert.equal(states[5].tw, 165.6);
assert.equal(states[6].snww[2], 1024);
assert.equal(states[7].imw, true);
assert.equal(states[7].nst, 1);
assert.equal(states[7].fs?.s, 0);
assert.equal(states[7].aw, 120000);
assert.equal(plan.reserve, plan.debit * 10000);
assert.ok(states.every((s) => s.psid === "1"));
assert.throws(() => chain.accept({ ...request, id: "1", cs: 0.1 }, states[0]), /FREE_STAKE_LOCKED/);
assert.deepStrictEqual(
  SlotCommonResponse.fromBinary(SlotCommonResponse.toBinary(states[5])).fs,
  states[5].fs,
);

// 通过公共整局服务验证幂等、跨请求快照及一次扣款、末把结清，不连接外部钱包。
const wallet = new DemoWallet();
const rpc = new SlotsRpcDev(wallet);
const user = await rpc.getUser(wallet.open(config.id)!.atk, config.id);
const rounds = new Rounds<AnubisWrathBetRequest, State>(
  { rpc, store, paidEnabled: true, log: console, random: noRandom, now: () => 1234 },
  new LogicTest([hit, empty]),
  config.id,
);
const opened = await rounds.play(user, request);
const resumed = await rounds.play(user);
assert.equal(resumed.sid, opened.sid);
assert.deepStrictEqual(resumed.rl, opened.rl);
assert.equal(resumed.ci?.bl, opened.bl);
assert.equal(resumed.ci?.maxwm?.Value, 10000);
assert.equal(wallet.player(user).rounds.length, 0);
assert.deepStrictEqual(await rounds.play(user, request), { ...opened });
assert.equal(wallet.player(user).user.cents, user.cents - 1200);
await assert.rejects(rounds.play(user, { ...request, id: opened.sid, ml: 3 }), /FREE_STAKE_LOCKED/);
const continuation = { ...request, id: opened.sid };
const last = await rounds.play(user, continuation);
assert.deepStrictEqual(await rounds.play(user, continuation), last);
assert.equal(wallet.player(user).user.cents, user.cents - 1200 + 8280);
const [record] = wallet.player(user).rounds;
assert.deepStrictEqual(record.ge, [1, 3, 11]);
assert.deepStrictEqual(record.bd, [logic.genRecord(opened, 1234), logic.genRecord(last, 1234)]);
await store.close();
console.log({ files: files.length, spins: ids.size, paid, full, missingStart, missingEnd });
