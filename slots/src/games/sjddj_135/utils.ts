import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse as Spin } from "../../proto/135";
import { config } from "./config";

const { offsets } = config;
export type Board = Pick<Spin, "orl" | "gsb" | "rns" | "ngs">;
export interface ReelDraw {
  symbols: number[];
  frames: number[];
}

/** 同一批新落符号每轴至多一个夺宝，第三、四轴的普通符号独立抽取金框。 */
export function roll(st: number, column: number, count: number, random: RandomInt): ReelDraw {
  const reels = st === config.base ? config.reels.base : st === config.cascade ? config.reels.cascade : config.reels.free;
  const weights = reels[column];
  let ordinary = 0;
  for (let i = 1; i < 9; i++) ordinary += weights[i];
  const scatter = Math.floor(random(ordinary + weights[0]) / weights[0]);
  const symbols: number[] = [], frames: number[] = [];
  for (let row = 0; row < count; row++) {
    if (row === scatter) {
      symbols.push(config.scatter);
      frames.push(0);
      continue;
    }
    let draw = random(ordinary), symbol = 2;
    while ((draw -= weights[symbol - 1]) >= 0) symbol++;
    symbols.push(symbol);
    frames.push(weights[9] && random(ordinary) < weights[9] ? 1 : 0);
  }
  return { symbols, frames };
}

/** 按绝对位置查找所属卷轴。 */
function reel(position: number) {
  let col = 0;
  while (position >= offsets[col + 1]) col++;
  return col;
}

/** 按上把实际消除位置压实各轴，只向抽取器索取空位。金框先保留未动项，再按消除轴序自下而上追加。 */
export function assemble(draw: (column: number, count: number) => ReelDraw, prior?: Spin): Board {
  const board: Board = { orl: [], gsb: [], rns: [], ngs: [] };
  const { orl, gsb, rns, ngs } = board;
  if (!prior) {
    for (let c = 0; c < offsets.length - 1; c++) {
      const { symbols, frames } = draw(c, offsets[c + 1] - offsets[c]);
      orl.push(...symbols);
      for (let i = 0; i < frames.length; i++) if (frames[i]) gsb.push(offsets[c] + i);
    }
    return board;
  }

  const columns = new Set<number>();
  let removed = 0;
  for (const pos of prior.prbr) {
    removed |= 1 << pos;
    columns.add(reel(pos));
  }
  orl.push(...prior.rl);
  for (const pos of prior.gs) {
    const end = offsets[reel(pos) + 1];
    const below = (1 << end) - (1 << (pos + 1));
    if (!(removed & below)) gsb.push(pos);
  }
  for (let c = 0; c < offsets.length - 1; c++) {
    rns.push({ Value: [] });
    ngs.push({ Value: [] });
  }
  for (const c of columns) {
    const start = offsets[c];
    let dest = offsets[c + 1];
    for (let src = dest - 1; src >= start; src--) {
      if (removed & (1 << src)) continue;
      orl[--dest] = prior.rl[src];
      if (dest !== src && prior.gs.includes(src)) gsb.push(dest);
    }
    const { symbols, frames } = draw(c, dest - start);
    rns[c].Value = symbols;
    ngs[c].Value = frames;
    for (let i = symbols.length - 1; i >= 0; i--) {
      orl[start + i] = symbols[i];
      if (frames[i]) gsb.push(start + i);
    }
  }
  return board;
}

/** 在金框转化前判定从首轴开始的全部中奖路。共用百搭按符号分别计奖，消除位置只记录一次。返回倍乘前的分。 */
export function evaluate(state: Spin, unit: number) {
  const { orl, gsb, wp, lw, snww, wpl, prbr, gs, wgs } = state;
  let total = 0, winners = 0;
  const rates: string[] = [];
  for (const symbol of orl) if (symbol === config.scatter) state.sc++;
  for (let symbol = 2; symbol < config.payouts.length + 2; symbol++) {
    if (orl[0] !== symbol && orl[1] !== symbol && orl[2] !== symbol) continue;
    let ways = 1, columns = 0;
    const positions: number[] = [];
    for (; columns < offsets.length - 1; columns++) {
      const start = positions.length;
      for (let i = offsets[columns]; i < offsets[columns + 1]; i++) {
        if (orl[i] === symbol || orl[i] === config.wild) positions.push(i);
      }
      if (positions.length === start) break;
      ways *= positions.length - start;
    }
    if (columns < 3) continue;
    const rate = config.payouts[symbol - 2][columns - 3];
    const amount = rate * ways * unit;
    rates.push(`"${symbol}":${rate}.0`);
    wp[symbol] = { Value: positions };
    lw[symbol] = amount / 100;
    snww[symbol] = ways;
    total += amount;
    for (const i of positions) {
      if (winners & (1 << i)) continue;
      winners |= 1 << i;
      wpl.push(i);
      if (!gsb.includes(i)) prbr.push(i);
    }
  }
  if (total) state.rwsp = `{${rates.join(",")}}`;
  for (const pos of gsb) (winners & (1 << pos) ? wgs : gs).push(pos);
  state.rl = wgs.length ? orl.slice() : orl;
  for (const pos of wgs) state.rl[pos] = config.wild;
  state.twbm = total / 100;
  return total;
}

/** 将分转为校验串所需的金额文本，整元也保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 逐行写入转化后的盘面，短轴没有占位符。每个中奖符号独立列出轴、行坐标。 */
export function hashResult(state: Spin, bet: number, payout: number) {
  const turn = Object.values(state.fstc).reduce((sum, count) => sum + count, 0);
  let result = `${turn}:`;
  for (let row = 0; row < 5; row++) {
    let separator = "";
    for (let c = 0; c < offsets.length - 1; c++) {
      const pos = offsets[c] + row;
      if (pos >= offsets[c + 1]) continue;
      result += separator + state.rl[pos];
      separator = ";";
    }
    result += "#";
  }
  const suffix = `MV#${decimal(bet)}#MT#${state.gm}#`;
  if (!state.wpl.length) result += suffix;
  for (const [symbol, positions] of Object.entries(state.wp)) {
    result += `R#${symbol}#`;
    for (const pos of positions.Value) {
      const c = reel(pos);
      result += `${c}${pos - offsets[c]}`;
    }
    result += `#${suffix}`;
  }
  return `${result}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 还原历史的数组、空值和纯历史字段，区分无金框与全部金框已转为百搭。 */
export function historyDetail(state: Spin) {
  const wins = state.wpl.length > 0, framed = state.gsb.length > 0;
  return {
    ...state,
    wp: wins ? Object.fromEntries(Object.entries(state.wp).map(([k, v]) => [k, v.Value])) : null,
    lw: wins ? state.lw : null,
    snww: wins ? state.snww : null,
    wpl: wins ? state.wpl : null,
    prbr: wins ? state.prbr : null,
    gsb: framed ? state.gsb : null,
    gs: framed ? state.gs : null,
    wgs: framed && wins ? state.wgs : null,
    rns: state.rns.length ? state.rns.map((r) => r.Value) : null,
    ngs: state.ngs.length ? state.ngs.map((r) => r.Value) : null,
    fs: state.fs ?? null,
    fstc: state.st === config.base ? null : state.fstc,
    rwsp: state.rwsp ? JSON.parse(state.rwsp) as Record<number, number> : null,
    crtw: 0,
    ab: null,
    fb: null,
    pmt: null,
    wbn: null,
    wfg: null,
    ocr: null,
    mr: null,
  };
}
