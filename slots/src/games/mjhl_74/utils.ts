import type { SlotCommonResponse as State } from "../../proto/74";
import { config, type Stage } from "./config";

// 预生成时保留连消所用的卷轴组。公共历史接口只传首把和可见把数，故本局共享免费入口序号。
export type Spin = State & { reelSet?: number; round?: { freeAt?: number } };
export type Board = Pick<State, "orl" | "ssb" | "rs">;
const { rows, heights } = config;

/** 从各轴底部向上压紧未消除的牌，百搭随牌下落，仍为金色的牌保留编号和位移。 */
export function drop(previous: State) {
  const removed = new Set(previous.ptbr);
  const orl = new Array<number>(previous.rl.length);
  const ssb: State["ssb"] = {};
  const rs: NonNullable<State["rs"]> = { sspt: {}, rns: [], rnss: [], bsb: [] };
  for (let start = 0; start < orl.length; start += rows) {
    let dest = start + rows;
    for (let p = dest - 1; p >= start; p--) {
      if (!removed.has(p)) orl[--dest] = previous.rl[p];
    }
    rs.rns.push({ Value: new Array<number>(dest - start) });
    rs.rnss.push({ Value: [] });
  }
  let last = 0;
  for (const id in previous.ss) {
    const op = previous.ss[id];
    let np = op;
    for (let p = op + 1; p % rows; p++) if (removed.has(p)) np++;
    if (np !== op) rs.sspt[id] = { op, np };
    ssb[id] = np;
    last = Math.max(last, Number(id));
  }
  return { orl, ssb, rs, last };
}

/** 以转化前的可见牌判定左起连续轴，按牌号升序归并共享百搭。单注及返回的未乘倍奖金均为分。 */
export function evaluate(state: State, unit: number) {
  const { orl, ssb, wp, lw, snww, ptbr } = state;
  let candidates = 0;
  for (let col = 0; col < heights.length; col++) {
    for (let row = 1; row <= heights[col]; row++) {
      const symbol = orl[col * rows + row];
      if (symbol === config.scatter) state.sc++;
      else if (col === 0) candidates |= 1 << symbol;
    }
  }
  const rates: string[] = [];
  let total = 0;
  for (let id = 2; id < config.payouts.length + 2; id++) {
    if (!(candidates & (1 << id))) continue;
    const positions: number[] = [];
    let cols = 0,
      ways = 1;
    for (; cols < heights.length; cols++) {
      const before = positions.length;
      for (let row = 1; row <= heights[cols]; row++) {
        const p = cols * rows + row;
        if (orl[p] === id || orl[p] === config.wild) positions.push(p);
      }
      if (positions.length === before) break;
      ways *= positions.length - before;
    }
    if (cols < 3) continue;
    const rate = config.payouts[id - 2][cols - 3];
    const cents = unit * ways * rate;
    total += cents;
    wp[id] = { Value: positions };
    snww[id] = ways;
    lw[id] = cents / 100;
    rates.push(`"${id}":${rate}.0`);
  }
  state.rl = orl;
  if (!total) {
    state.ss = ssb;
    return 0;
  }
  // 35 格超过 32 位位图的范围。用位置表区分金牌、已消除牌和未处理牌。
  const marks = new Uint8Array(orl.length);
  for (const id in ssb) marks[ssb[id]] = 1;
  for (const id in wp) {
    for (const pos of wp[id].Value) {
      if (!marks[pos]) ptbr.push(pos);
      marks[pos] = 2;
    }
  }
  for (const id in ssb) {
    const pos = ssb[id];
    if (marks[pos] === 2) {
      if (state.rl === orl) state.rl = orl.slice();
      state.rl[pos] = config.wild;
    } else state.ss[id] = pos;
  }
  state.lwa = total / 100;
  state.rwsp = `{${rates.join(",")}}`;
  return total;
}

/** 按整数分生成校验串金额，整元保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 校验串按行记录含缓冲区的转化后盘面，坐标按列、行排列，MG 已包含本轮乘数。 */
export function hashResult({ rl, wp }: State, turn: number, bet: number, payout: number) {
  let hash = `${turn}:`;
  for (let i = 0; i < rows; i++) {
    hash += `${rl[i]};${rl[i + 7]};${rl[i + 14]};${rl[i + 21]};${rl[i + 28]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  if (!payout) hash += suffix;
  for (const id in wp) {
    hash += `R#${id}#`;
    for (const p of wp[id].Value) hash += `${Math.floor(p / rows)}${p % rows}`;
    hash += `#${suffix}`;
  }
  return `${hash}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 中奖优先继续掉落，连消结束后才进入下一次免费转或付费局。 */
export function nextStage(st: Stage, won: boolean, hasFree: boolean): Stage {
  if (won)
    return st === config.free || st === config.freeCascade ? config.freeCascade : config.cascade;
  return hasFree ? config.free : config.base;
}

/** 将已结算盘面投影成历史 JSON，展开 protobuf 包装并保留空数组与空对象的区别。 */
export function historyDetail(state: Spin) {
  const { ci, rs, fs, round, reelSet, ...gd } = state;
  const win = state.tw > 0;
  return {
    ...gd,
    wp: win ? Object.fromEntries(Object.entries(state.wp).map(([k, v]) => [k, v.Value])) : null,
    lw: win ? state.lw : null,
    snww: win ? state.snww : null,
    ptbr: win ? state.ptbr : null,
    rwsp: win ? (JSON.parse(state.rwsp) as Record<number, number>) : null,
    ssb: Object.keys(state.ssb).length ? state.ssb : null,
    ss: Object.keys(state.ss).length ? state.ss : null,
    fstc: state.st === config.base ? null : state.fstc,
    fs: fs ? { ...fs } : null,
    rs: rs
      ? {
          sspt: Object.fromEntries(
            Object.entries(rs.sspt).map(([k, { op, np }]) => [k, { op, np }]),
          ),
          rns: rs.rns.map((v) => v.Value),
          rnss: rs.rnss.map((v) => v.Value),
          bsb: rs.bsb,
        }
      : null,
    ab: null,
    fb: null,
    pmt: null,
    wbn: null,
    wfg: null,
    mr: null,
    ocr: null,
  };
}
