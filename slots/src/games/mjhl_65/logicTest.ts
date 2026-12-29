import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { DemoWallet } from "../../../../cache/slots/session";
import { generateRound } from "../../core/round";
import { MahjongWaysBetRequest, SlotCommonResponse as State } from "../../proto/65";
import { SlotsRpcDev } from "../../rpc/dev";
import type { SlotRecord } from "../../rpc/types";
import { Rounds } from "../../session/rounds";
import { config, type Stage } from "./config";
import { Logic } from "./logic";
import { nextStage } from "./utils";

type Row = Omit<SlotRecord["bd"][number], "gd"> & {
  gd: Pick<State, "orl" | "sid" | "psid" | "blb" | "st" | "nst" | "hashr" | "ssaw" | "aw"> & {
    ssb: State["ssb"] | null;
    fstc: State["fstc"] | null;
    fs: NonNullable<State["fs"]> | null;
    rs: {
      rns: number[][];
      rnss: number[][];
      bsb: number[];
      sspt: NonNullable<State["rs"]>["sspt"];
    } | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };
type Tiles = Pick<Row["gd"], "orl" | "ssb">;
const request = MahjongWaysBetRequest.create({ id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2 });
const noRandom = (): never => assert.fail("未提供盘面符号");

class LogicTest extends Logic {
  private readonly tiles: Tiles;
  private readonly gold: Set<number>;

  /** 只接收转化前的牌和金色标记，掉落位置、金牌编号及百搭均由正式逻辑生成。 */
  constructor({ orl, ssb }: Tiles) {
    super();
    this.tiles = { orl, ssb };
    this.gold = new Set(Object.values(ssb ?? {}));
  }

  /** 只提供正式逻辑实际要求抽取的格子，旧牌不能从下一把的预期盘面复制。 */
  protected override genSymbol(_st: Stage, pos: number) {
    return { symbol: this.tiles.orl[pos], gold: this.gold.has(pos) };
  }

  /** 缺首时只求单盘结果与增量。首盘若已在连消，保留所见金牌标识，无法还原上次移动。 */
  fragment(
    st: Stage,
    prior: State | undefined,
    depth: number,
    turn: number,
    sid: string,
    psid: string,
    cents: number,
  ) {
    const board =
      !prior && st !== config.free
        ? { orl: this.tiles.orl, ssb: this.tiles.ssb ?? {} }
        : this.board(st, prior ?? this.gameInfo(cents), noRandom);
    return this.outcome(request, board, st, depth, turn, sid, psid, cents);
  }
}

/** 缺页首盘无法确定消除了哪些旧牌；仍核对补牌内容、金牌行、每个移动终点及方向。 */
function checkFirstDrop({ orl, ssb, rs }: Row["gd"], label: string) {
  assert.ok(rs, label);
  assertExact(rs.bsb, [], label);
  assert.equal(rs.rns.length, 5, label);
  assert.equal(rs.rnss.length, 5, label);
  for (const [col, symbols] of rs.rns.entries()) {
    const start = col * 6;
    assert.ok(symbols.length <= 4, label);
    assertExact(symbols, orl.slice(start, start + symbols.length), label);
    const rows = Object.values(ssb ?? {})
      .map((p) => p - start)
      .filter((p) => p >= 0 && p < symbols.length);
    assertExact(rs.rnss[col], rows, label);
  }
  for (const [key, { op, np }] of Object.entries(rs.sspt)) {
    assert.equal(ssb?.[+key], np, label);
    assert.equal(Math.floor(op / 6), Math.floor(np / 6), label);
    assert.ok(op < np && np - op <= rs.rns[Math.floor(np / 6)].length, label);
  }
}

/** 缺首组以相邻记录的差额验累计字段，绝对偏移未知的首项不作为开奖输入。 */
function fragmentExpected(row: Row, before: Row["gd"] | undefined, label: string) {
  const { gd } = row;
  const { fstc, fs, hashr, st } = gd;
  const cascade = st === config.cascade || st === config.freeCascade;
  if (!before && cascade) checkFirstDrop(gd, label);
  const delta = (v: number, old: number) => (Math.round(v * 100) - Math.round(old * 100)) / 100;
  const step: State["fstc"] = {};
  assert.ok(fstc, label);
  for (const [key, n] of Object.entries(fstc)) {
    const change = n - (before?.fstc?.[+key] ?? 0);
    if (change) step[+key] = change;
  }
  assert.equal(
    Number(hashr.split(":")[0]),
    Object.values(fstc).reduce((a, b) => a + b, 0),
    label,
  );
  assert.ok(fstc[st] > 0, label);
  if (fs) {
    assertSameFields(fs, { aw: 0, s: 0, ts: 0, nosa: 0 }, `${label}.gd.fs`);
    assert.equal(fs.ts - fs.s, fstc[config.free] ?? 0, label);
    assert.ok(fs.s >= 0 && fs.ts >= config.freeSpins && fs.aw <= gd.aw, label);
    if (gd.nst === config.free) assert.ok(fs.s > 0, label);
  }
  return {
    ...row,
    gd: {
      ...gd,
      rs: before ? gd.rs : null,
      hashr: hashr.slice(hashr.indexOf(":") + 1),
      fstc: before ? step : undefined,
      aw: before ? delta(gd.aw, before.aw) : undefined,
      ssaw: !cascade ? gd.ssaw : before ? delta(gd.ssaw, before.ssaw) : undefined,
      fs: fs && {
        aw: before ? delta(fs.aw, before.fs?.aw ?? 0) : undefined,
        s: before ? fs.s - (before.fs?.s ?? 0) : undefined,
        ts: before ? fs.ts - (before.fs?.ts ?? 0) : undefined,
        nosa: fs.nosa,
      },
    },
  };
}

/** 缺首组均有末把。枚举起始连消层级并独立推完整段，全段必须同时符合一种合法路径。 */
function replayFragment(group: Group, label: string) {
  const { bd, tid } = group;
  const start = bd[0].gd.st as Stage;
  assert.equal(bd.at(-1)!.gd.nst, config.base, label);
  const expected = bd.map((row, i) =>
    fragmentExpected(row, bd[i - 1]?.gd, `${label} sid=${row.tid}`),
  );
  const depths = start === config.free ? [0] : config.multipliers.map((_, i) => i + 1);
  const paths = depths.map((depth) => {
    let st = start,
      prior: State | undefined,
      cents = Math.round(bd[0].gd.blb * 100);
    return bd.map(({ gd, tid: sid, bt }, i) => {
      const logic = new LogicTest(gd);
      const { state, payout, freeDelta } = logic.fragment(st, prior, depth, i, sid, tid, cents);
      const row = logic.genRecord(state, bt);
      const cascade = st === config.cascade || st === config.freeCascade;
      // 对已结束的片段，非末把的无奖盘必然还有下一转；剩余次数另以差值和终值核对。
      st = nextStage(st, payout > 0, Number(i + 1 < bd.length));
      prior = state;
      cents += payout;
      depth = state.cwc;
      return {
        ...row,
        gd: {
          ...row.gd,
          nst: st,
          hashr: state.hashr.slice(state.hashr.indexOf(":") + 1),
          fstc: i ? state.fstc : undefined,
          aw: i ? state.tw : undefined,
          ssaw: !cascade || i ? state.tw : undefined,
          fs: freeDelta
            ? {
                aw: i ? freeDelta.aw : undefined,
                s: i ? freeDelta.s : undefined,
                ts: i ? freeDelta.ts : undefined,
                nosa: freeDelta.nosa,
              }
            : null,
        },
      };
    });
  });
  const actual = paths.find((path) => isDeepStrictEqual(path, expected)) ?? paths[0];
  for (const [i, row] of actual.entries())
    assertExact(row, expected[i], `${label} sid=${row.tid}`);
  assert.equal(bd.at(-1)!.gd.fs?.s ?? 0, 0, label);
  return actual;
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^65-.*\.json$/.test(name));
assert.ok(files.length);
const logic = new Logic();
const ids = new Set<string>();
let paid = 0,
  truncated = 0,
  fragments = 0,
  fragmentSpins = 0,
  free = 0,
  cascades = 0;
for (const name of files) {
  const { groups }: { groups: Group[] } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  let previous: State | undefined,
    lastTime = 0;
  for (const group of groups.reverse()) {
    const { bd, tid } = group;
    const label = `${name} sid=${bd[0].tid}`;
    const fragment = bd[0].tid !== tid;
    let cost = 0,
      credited = 0;
    const stages = new Set<number>();
    if (fragment) {
      fragments++;
      fragmentSpins += bd.length;
      const rows = replayFragment(group, label);
      for (const row of rows) {
        credited += Math.round(row.gd.tw * 100);
        for (const event of row.gd.ge) stages.add(event);
      }
      previous = undefined;
    } else {
      paid++;
      assert.equal(group.bt, bd[0].bt, label);
      // 抓取中有数分钟的跨页空档，只在断点使用首把扣款前钱包作为新基线。
      if (!previous || bd[0].bt - lastTime > 60_000)
        previous = logic.gameInfo(Math.round(bd[0].gd.blb * 100));
      assert.ok(logic.complete(previous), label);
      let first: State | undefined;
      for (const expected of bd) {
        const { tid: sid, bt, gd } = expected;
        const game = new LogicTest(gd);
        const accepted = game.accept({ ...request, id: previous.sid }, previous);
        const result = accepted.draw(sid, Math.round(previous.bl * 100) - accepted.debit, noRandom);
        previous = result.state;
        first ??= previous;
        const record = game.genRecord(previous, bt);
        assertExact(record, expected, `${name} sid=${sid}`);
        for (const event of previous.ge) stages.add(event);
        cost += accepted.debit;
        credited += result.payout;
      }
      assertExact(logic.events(first!, bd.length, previous), group.ge, label);
      if (!logic.complete(previous)) {
        truncated++;
        previous = undefined;
      }
    }
    for (const row of bd) {
      const id = `${name} sid=${row.tid}`;
      assert.equal(row.gd.psid, tid, id);
      assert.equal(row.gd.sid, row.tid, id);
      assert.ok(!ids.has(row.tid), id);
      ids.add(row.tid);
      if (row.gd.st === config.free) free++;
      if (row.gd.rs) cascades++;
    }
    lastTime = bd.at(-1)!.bt;
    const { bd: ignored, bt, ...summary } = group;
    assertExact(
      {
        tid: bd[0].gd.psid,
        gid: config.id,
        cc: "PGC",
        gtba: cost / 100,
        gtwa: credited / 100,
        gtwla: (credited - cost) / 100,
        ge: [...stages].sort((a, b) => a - b),
        mgcc: 0,
        fscc: 0,
      },
      summary,
      label,
    );
  }
}

// 1024 路满屏，逐档检查分值、最高赔付、重复计算与协议往返。
const full = new LogicTest({ orl: Array<number>(30).fill(2), ssb: null });
const initial = logic.gameInfo(10_000_000);
assert.deepStrictEqual(State.fromBinary(State.toBinary(initial)).ci?.cs, [0.03, 0.1, 0.3, 0.9]);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const bet = { ...request, cs: coin / 100, ml };
    const spin = full.accept(bet, initial);
    assert.equal(spin.debit, coin * ml * 20);
    const { state, payout } = spin.draw("1", 0, noRandom);
    assert.equal(state.snww[2], 1024);
    assert.equal(payout, 1024 * 100 * coin * ml);
    assert.equal(state.gwt, 4);
    assert.deepStrictEqual(
      logic.genRecord(State.fromBinary(State.toBinary(state)), 0),
      logic.genRecord(state, 0),
    );
    const normal = logic.accept(bet, initial);
    const first = normal.draw("1", 0, (n) => n - 1);
    assert.deepStrictEqual(
      first,
      normal.draw("1", 0, (n) => n - 1),
    );
    assert.equal(first.state.snww[9], 1024);
  }
}
for (const change of [
  { cs: NaN },
  { cs: 0 },
  { cs: 0.30001 },
  { ml: 0 },
  { ml: 1.5 },
  { ml: 11 },
  { fb: 1 },
  { ab: 1 },
]) {
  assert.throws(() => logic.accept({ ...request, ...change }, initial), /INVALID_STAKE/);
}
assert.throws(
  () => generateRound(logic, request, initial, 1199, 0, noRandom, noRandom),
  /INSUFFICIENT_BALANCE/,
);
// 独立盘面夹具：不含夺宝且无连续三轴可中奖，不依赖 config.initial。
const scatterBoard: number[] = [
  9, 2, 3, 4, 5, 8, 8, 6, 7, 8, 9, 5, 5, 2, 4, 6, 8, 7, 7, 3, 5, 7, 9, 6, 6, 2, 3, 4, 5, 9,
];
for (let p = 1; p < 30; p += 6) scatterBoard[p] = config.scatter;
const scatterGame = new LogicTest({ orl: scatterBoard, ssb: null });
const trigger = scatterGame.accept(request, initial).draw("1", 0, noRandom).state;
assert.equal(trigger.fs?.s, 16);
assert.equal(trigger.sc, 5);
assert.throws(() => logic.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => logic.accept({ ...request, id: "1", ml: 1 }, trigger), /FREE_STAKE_LOCKED/);
const add = scatterGame.accept({ ...request, id: "1" }, trigger);
assert.equal(add.debit, 0);
const retrigger = add.draw("2", 0, noRandom).state;
assert.deepStrictEqual(retrigger.fs, { aw: 0, s: 31, ts: 32, nosa: 16 });
assert.equal(retrigger.psid, "1");

// 使用本地试玩账本及公共整局服务，验证同前驱重发、跨实例续转和仅一次扣付。
const wallet = new DemoWallet();
const { atk } = wallet.open()!;
wallet.session(atk)!.gameId = config.id;
const rpc = new SlotsRpcDev(wallet);
const user = await rpc.getUser(atk, config.id);
const store = new MemoryStore();
const confirmations: unknown[] = [];
const runtime = {
  rpc,
  store,
  log: { ...console, info: (...args: unknown[]) => confirmations.push(args) },
  paidEnabled: true,
  now: () => 1000,
  random: noRandom,
};
const single = [
  2, 9, 3, 3, 3, 3, 4, 9, 4, 4, 4, 4, 5, 9, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 7, 7, 7, 7, 7, 7,
];
const oneWin = new LogicTest({ orl: single, ssb: { 1: 7 } });
const rounds = new Rounds<MahjongWaysBetRequest, State>(runtime, oneWin);
const [first, retry] = await Promise.all([rounds.play(user, request), rounds.play(user, request)]);
assert.equal(first.sid, retry.sid);
assert.equal(first.rl[7], config.wild);
assert.equal(first.nst, config.cascade);
assert.equal(first.tw, 1.2);
assert.deepStrictEqual(first.ptbr, [1, 13]);
const resumed = new Rounds<MahjongWaysBetRequest, State>(runtime, logic);
const more = { ...request, id: first.sid };
await assert.rejects(resumed.play(user, { ...more, cs: 0.1 }), /FREE_STAKE_LOCKED/);
let last = first;
while (!logic.complete(last)) {
  const input = { ...request, id: last.sid };
  last = await resumed.play(user, input);
  assert.equal((await resumed.play(user, input)).sid, last.sid);
  assert.equal(last.psid, first.sid);
  assert.equal(last.tb, 0);
  assert.deepStrictEqual(
    logic.genRecord(State.fromBinary(State.toBinary(last)), 0),
    logic.genRecord(last, 0),
  );
}
const summary = await rpc.summary({ ...user, from: 0, to: 1000, page: 1, size: 1 });
assert.equal(confirmations.length, 2);
assert.equal(summary.count, 2);
assert.equal(summary.debit, 1200);
assert.equal(summary.payout, Math.round(last.aw * 100));
assert.equal((await rpc.getUser(atk, config.id)).cents, user.cents - 1200 + summary.payout);
await store.close();

// 同一固定种子跨档回放随机整局，检验免费、连消的预占总额及归一化回报。
let reference: number | undefined;
for (const [cs, ml] of [
  [0.03, 1],
  [0.3, 2],
  [0.9, 10],
]) {
  let seed = 65001,
    seq = 0,
    win = 0,
    debit = 0;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  let prior = initial;
  for (let i = 0; i < 1000; i++) {
    const plan = generateRound(
      logic,
      { ...request, cs, ml, id: prior.sid },
      prior,
      10_000_000,
      i,
      () => String(++seq),
      random,
    );
    prior = plan.spins.at(-1)!.state;
    assert.equal(Math.round(prior.aw * 100), plan.spins[0].payout + plan.reserve);
    assert.equal(Math.round(prior.bl * 100), 10_000_000 - plan.debit + Math.round(prior.aw * 100));
    debit += plan.debit;
    win += plan.spins[0].payout + plan.reserve;
  }
  reference ??= win / debit;
  assert.equal(win / debit, reference);
  console.log({
    cs,
    ml,
    rounds: 1000,
    spins: seq,
    stake: debit / 100,
    payout: win / 100,
    rtp: win / debit,
  });
}
console.log({
  files: files.length,
  spins: ids.size,
  paid,
  free,
  cascades,
  truncated,
  fragments,
  fragmentSpins,
});
