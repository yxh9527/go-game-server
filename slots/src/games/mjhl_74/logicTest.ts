import assert from "node:assert/strict";
import { assertExact, assertSameFields } from "../../../tests/assertExact";
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MemoryStore } from "../../../../cache/slots/memoryStore";
import { DemoWallet } from "../../../../cache/slots/session";
import { generateRound } from "../../core/round";
import { MahjongWays2BetRequest as Request, SlotCommonResponse as State } from "../../proto/74";
import { SlotsRpcDev } from "../../rpc/dev";
import type { SlotRecord } from "../../rpc/types";
import { Rounds } from "../../session/rounds";
import { config, type Stage } from "./config";
import { Logic } from "./logic";
import { nextStage } from "./utils";

type Row = Omit<SlotRecord["bd"][number], "gd"> & {
  gd: Pick<State, "orl" | "sid" | "psid" | "st" | "nst" | "hashr" | "blb" | "aw" | "ssaw"> & {
    ssb: State["ssb"] | null;
    fs: NonNullable<State["fs"]> | null;
    fstc: State["fstc"] | null;
    rs:
      | (Pick<NonNullable<State["rs"]>, "bsb" | "sspt"> & { rns: number[][]; rnss: number[][] })
      | null;
  };
};
type Group = Omit<SlotRecord, "bd"> & { bd: Row[] };
type Tiles = Pick<Row["gd"], "orl" | "ssb">;
const request = Request.create({ id: "0", cs: 0.3, ml: 2, pf: 2, wk: "0_C", btt: 2 });
const noRandom = (): never => assert.fail("余额不足时不应开奖");
// 回放只允许新转选择卷轴组，所有新牌由 genSymbol 提供。
const sampleRandom = (n: number) => {
  assert.ok(n === config.reelGroups[1][1] || n === config.reelGroups[21][1]);
  return 0;
};

class LogicTest extends Logic {
  private readonly tiles: Tiles;
  private readonly gold: Set<number>;

  /** 仅保存变换前的符号与金牌标识。 */
  constructor({ orl, ssb }: Tiles) {
    super();
    this.tiles = { orl, ssb };
    this.gold = new Set(Object.values(ssb ?? {}));
  }

  /** 只提供正式铺盘要求的新格子，原有牌的位置及百搭由掉落逻辑确定。 */
  protected override genSymbol(_st: Stage, pos: number) {
    return { symbol: this.tiles.orl[pos], gold: this.gold.has(pos) };
  }

  /** 缺首片段从可见的第一张盘面起判奖，此后继续用上一把的正式结果掉落。 */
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
        : this.board(st, prior ?? this.gameInfo(cents), noRandom, 0);
    return this.outcome(request, board, st, depth, turn, sid, psid, cents);
  }
}

/** 缺失旧盘时，仍能检查顶部补牌、补入金牌的行号和原有金牌的移动方向及终点。 */
function checkFirstDrop({ orl, ssb, rs }: Row["gd"], label: string) {
  assert.ok(rs, label);
  assertExact(rs.bsb, [], label);
  assert.equal(rs.rns.length, config.heights.length, label);
  assert.equal(rs.rnss.length, config.heights.length, label);
  for (const [col, symbols] of rs.rns.entries()) {
    const start = col * config.rows;
    assert.ok(symbols.length <= config.heights[col], label);
    assertExact(symbols, orl.slice(start, start + symbols.length), label);
    const gold = Object.values(ssb ?? {})
      .map((p) => p - start)
      .filter((row) => row >= 0 && row < symbols.length)
      .sort((a, b) => b - a);
    assertExact(rs.rnss[col], gold, label);
  }
  for (const [id, { op, np }] of Object.entries(rs.sspt)) {
    const col = Math.floor(np / config.rows);
    assert.equal(ssb?.[+id], np, label);
    assert.equal(Math.floor(op / config.rows), col, label);
    assert.ok(op < np && np - op <= rs.rns[col].length, label);
  }
}

/** 对缺首行未知的累计基线只比较相邻差额，校验串序号另与整局各阶段计数核对。 */
function fragmentExpected(row: Row, before: Row["gd"] | undefined, label: string) {
  const { gd } = row;
  const { st, fstc, fs, hashr } = gd;
  const cascade = st === config.cascade || st === config.freeCascade;
  if (!before && cascade) checkFirstDrop(gd, label);
  const delta = (value: number, prev: number) =>
    (Math.round(value * 100) - Math.round(prev * 100)) / 100;
  assert.ok(fstc && fstc[st] > 0, label);
  const step: State["fstc"] = {};
  for (const [key, n] of Object.entries(fstc)) {
    const diff = n - (before?.fstc?.[+key] ?? 0);
    if (diff) step[+key] = diff;
  }
  if (before?.fstc) for (const k in before.fstc) assert.ok(k in fstc, label);
  const turn = Object.values(fstc).reduce((a, b) => a + b, 0);
  assert.equal(hashr.split(":")[0], String(turn), label);
  if (fs) {
    assertSameFields(fs, { aw: 0, s: 0, ts: 0, nosa: 0 }, `${label}.gd.fs`);
    assert.equal(fs.ts - fs.s, fstc[config.free] ?? 0, label);
    assert.ok(fs.s >= 0 && fs.ts >= config.freeSpins && fs.aw <= gd.aw, label);
    if (gd.nst === config.free) assert.ok(fs.s > 0, label);
  }
  const knownFree = before || st === config.cascade;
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
        aw: knownFree ? delta(fs.aw, before?.fs?.aw ?? 0) : undefined,
        s: knownFree ? fs.s - (before?.fs?.s ?? 0) : undefined,
        ts: knownFree ? fs.ts - (before?.fs?.ts ?? 0) : undefined,
        nosa: fs.nosa,
      },
    },
  };
}

/** 缺首组均有末把。枚举合法入口，结果仅用于断言匹配，不以样本倍率、赢分或计数器驱动后续计算。 */
function replayFragment({ bd, tid }: Group, name: string) {
  const expected = bd.map((row, i) =>
    fragmentExpected(row, bd[i - 1]?.gd, `${name} sid=${row.tid}`),
  );
  const last = bd.at(-1)!;
  assert.equal(last.gd.nst, config.base, `${name} sid=${last.tid}`);
  assert.equal(last.gd.fs?.s ?? 0, 0, `${name} sid=${last.tid}`);
  let prior: State | undefined;
  let st: Stage = config.free;
  let cents = Math.round(bd[0].gd.blb * 100);
  let credited = 0;
  const events = new Set<number>();
  for (const [i, { gd, tid: sid, bt }] of bd.entries()) {
    const game = new LogicTest(gd);
    const label = `${name} sid=${sid}`;
    // 无前驱的首盘可为免费新转或任意层级的普通/免费连消。2048 是公共整局把数上限。
    const candidate = (stage: Stage, depth: number) => {
      const { state, payout, freeDelta } = game.fragment(stage, prior, depth, i, sid, tid, cents);
      const row = game.genRecord(state, bt);
      const knownFree = i > 0 || stage === config.cascade;
      const nst = nextStage(stage, payout > 0, !!freeDelta && i + 1 < bd.length);
      const actual = {
        ...row,
        gd: {
          ...row.gd,
          nst,
          hashr: state.hashr.slice(state.hashr.indexOf(":") + 1),
          fstc: i ? state.fstc : undefined,
          aw: i ? state.tw : undefined,
          ssaw: i || stage === config.free ? state.tw : undefined,
          fs: freeDelta
            ? {
                aw: knownFree ? freeDelta.aw : undefined,
                s: knownFree ? freeDelta.s : undefined,
                ts: knownFree ? freeDelta.ts : undefined,
                nosa: freeDelta.nosa,
              }
            : null,
        },
      };
      return { state, payout, nst, actual };
    };
    let result = candidate(st, prior?.cwc ?? 0);
    if (!prior && !isDeepStrictEqual(result.actual, expected[i])) {
      outer: for (let depth = 1; depth < 2048; depth++) {
        for (const stage of [config.cascade, config.freeCascade] as const) {
          result = candidate(stage, depth);
          if (isDeepStrictEqual(result.actual, expected[i])) break outer;
        }
      }
    }
    assertExact(result.actual, expected[i], label);
    prior = result.state;
    st = result.nst;
    credited += result.payout;
    cents += result.payout;
    for (const event of prior.ge) events.add(event);
  }
  return { credited, ge: [...events].sort((a, b) => a - b) };
}

const dir = new URL("../../../testData/", import.meta.url);
const files = readdirSync(dir).filter((name) => /^74-.*\.json$/.test(name));
assert.ok(files.length);
const logic = new Logic();
const ids = new Set<string>();
let paid = 0,
  free = 0,
  cascades = 0,
  fragments = 0,
  fragmentSpins = 0,
  truncated = 0;
for (const name of files) {
  const { groups, counts }: { groups: Group[]; counts: { groups: number; bets: number } } =
    JSON.parse(readFileSync(new URL(name, dir), "utf8"));
  let previous: State | undefined,
    lastTime = 0;
  const start = ids.size;
  for (const group of groups.reverse()) {
    const { bd, tid, bt, ...summary } = group;
    const label = `${name} sid=${bd[0].tid}`;
    let cost = 0,
      credited = 0;
    let ge: number[];
    if (bd[0].tid !== tid) {
      fragments++;
      fragmentSpins += bd.length;
      assert.ok(bt < bd[0].bt, label);
      ({ credited, ge } = replayFragment(group, name));
      previous = undefined;
    } else {
      paid++;
      assert.equal(bt, bd[0].bt, label);
      // 有跨页数分钟的缺口。只在文件开头或断点以外部钱包余额重新入场。
      if (!previous || bt - lastTime > 60_000)
        previous = logic.gameInfo(Math.round(bd[0].gd.blb * 100));
      assert.ok(logic.complete(previous), label);
      let first: State | undefined;
      for (const expected of bd) {
        const game = new LogicTest(expected.gd);
        const accepted = game.accept({ ...request, id: previous.sid }, previous);
        const { state, payout }: { state: State; payout: number } = accepted.draw(
          expected.tid,
          Math.round(previous.bl * 100) - accepted.debit,
          sampleRandom,
        );
        first ??= state;
        previous = state;
        assertExact(
          game.genRecord(state, expected.bt),
          expected,
          `${name} sid=${expected.tid}`,
        );
        cost += accepted.debit;
        credited += payout;
      }
      ge = logic.events(first!, bd.length);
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
      assert.ok(row.bt >= lastTime, id);
      lastTime = row.bt;
      ids.add(row.tid);
      if (row.gd.st === config.free) free++;
      if (row.gd.rs) cascades++;
    }
    assertExact(
      {
        gid: config.id,
        cc: "PGC",
        gtba: cost / 100,
        gtwa: credited / 100,
        gtwla: (credited - cost) / 100,
        ge,
        mgcc: 0,
        fscc: 0,
      },
      summary,
      label,
    );
  }
  assertExact({ groups: groups.length, bets: ids.size - start }, counts, name);
}

// 最大 2,000 路覆盖右轴第 32 格，验证全档位的整数派彩、固定随机源和协议往返。
const full = new LogicTest({ orl: Array<number>(35).fill(2), ssb: null });
const initial = logic.gameInfo(10_000_000);
assert.deepStrictEqual(initial.rl, config.initial.rl);
assert.deepStrictEqual(initial.orl, config.initial.orl);
assert.deepStrictEqual(initial.ssb, config.initial.ssb);
assert.deepStrictEqual(initial.ss, config.initial.ss);
assert.deepStrictEqual(State.fromBinary(State.toBinary(initial)).ci?.cs, [0.03, 0.1, 0.3, 0.9]);
for (const coin of config.coinCents) {
  for (const ml of config.levels) {
    const bet = { ...request, cs: coin / 100, ml };
    const spin = full.accept(bet, initial);
    assert.equal(spin.debit, coin * ml * 20);
    const { state, payout } = spin.draw("1", 0, sampleRandom);
    assert.equal(state.snww[2], 2000);
    assert.equal(state.ptbr.at(-1), 32);
    assert.equal(payout, 2000 * 50 * coin * ml);
    assert.equal(state.gwt, 4);
    const normal = logic.accept(bet, initial);
    const first = normal.draw("1", 0, (n) => n - 1);
    assert.deepStrictEqual(
      first,
      normal.draw("1", 0, (n) => n - 1),
    );
    assert.equal(first.state.snww[10], 2000);
    assert.deepStrictEqual(
      logic.genRecord(State.fromBinary(State.toBinary(state)), 0),
      logic.genRecord(state, 0),
    );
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
const scatterBoard: number[] = [
  5, 9, 10, 2, 6, 10, 9, 8, 5, 4, 9, 5, 3, 3, 4, 10, 4, 4, 7, 7, 10, 2, 10, 2, 5, 10, 5, 7, 8, 9, 6,
  8, 6, 2, 9,
];
for (let p = 1; p < 35; p += 7) scatterBoard[p] = config.scatter;
const scatterGame = new LogicTest({ orl: scatterBoard, ssb: null });
const trigger = scatterGame.accept(request, initial).draw("1", 0, sampleRandom).state;
assert.equal(trigger.fs?.s, 14);
assert.equal(trigger.sc, 5);
assert.throws(() => logic.accept(request, trigger), /STALE_SPIN/);
assert.throws(() => logic.accept({ ...request, id: "1", ml: 1 }, trigger), /FREE_STAKE_LOCKED/);
const add = scatterGame.accept({ ...request, id: "1" }, trigger);
assert.equal(add.debit, 0);
const retrigger = add.draw("2", 0, sampleRandom).state;
assert.deepStrictEqual(retrigger.fs, { aw: 0, s: 27, ts: 28, nosa: 14 });
assert.equal(retrigger.psid, "1");
assert.deepStrictEqual(Object.values(retrigger.ssb), [14, 15, 16, 17, 18, 19, 20]);

// 经公共整局服务和内存账本并发重发，恢复连消时禁止再次开奖或扣款。
const wallet = new DemoWallet();
const { atk } = wallet.open(config.id)!;
const rpc = new SlotsRpcDev(wallet);
const user = await rpc.getUser(atk, config.id);
const store = new MemoryStore();
const runtime = {
  rpc,
  store,
  log: console,
  paidEnabled: true,
  now: () => 1000,
  random: sampleRandom,
};
const oneWin = new LogicTest({
  orl: [
    2, 9, 3, 3, 3, 3, 3, 4, 9, 4, 4, 4, 4, 4, 5, 9, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 7, 7, 7, 7,
    7, 7, 7,
  ],
  ssb: { 1: 8 },
});
const rounds = new Rounds<Request, State>(runtime, oneWin, config.id);
const [first, retry] = await Promise.all([rounds.play(user, request), rounds.play(user, request)]);
assert.equal(first.sid, retry.sid);
assert.equal(first.rl[8], config.wild);
assert.equal(first.tw, 0.6);
assert.deepStrictEqual(first.ptbr, [1, 15]);
const resumed = new Rounds<Request, State>(runtime, logic, config.id);
const more = { ...request, id: first.sid };
await assert.rejects(resumed.play(user, { ...more, cs: 0.1 }), /FREE_STAKE_LOCKED/);
const last = await resumed.play(user, more);
assert.equal(last.psid, first.sid);
assert.equal(last.tb, 0);
assert.ok(logic.complete(last));
assert.equal((await resumed.play(user, more)).sid, last.sid);
assert.deepStrictEqual(
  logic.genRecord(State.fromBinary(State.toBinary(last)), 0),
  logic.genRecord(last, 0),
);
const summary = await rpc.summary({ ...user, from: 0, to: 1000, page: 1, size: 1 });
assert.equal(summary.count, 2);
assert.equal(summary.debit, 1200);
assert.equal(summary.payout, 60);
assert.equal((await rpc.getUser(atk, config.id)).cents, user.cents - 1140);
await store.close();

// 固定种子逐档生成整局，验证派彩预占、余额守恒与归一化回报。
let reference: number | undefined;
for (const [cs, ml] of [
  [0.03, 1],
  [0.3, 2],
  [0.9, 10],
]) {
  let seed = 74001,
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
    const payout = plan.spins[0].payout + plan.reserve;
    assert.equal(Math.round(prior.aw * 100), payout);
    assert.equal(Math.round(prior.bl * 100), 10_000_000 - plan.debit + payout);
    debit += plan.debit;
    win += payout;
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
