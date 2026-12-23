import type { SlotCommonResponse as Spin } from "../../proto/1451122";
import { config } from "./config";

export type Board = Pick<Spin, "orl" | "cls">;

/** 下落时跳过粘性格，保留其余图案的列内顺序。cls 只记录新补入的图案，从上到下排列。 */
export function drop(previous: Spin, draw: (position: number) => number): Board {
  const orl = new Array<number>(25);
  const cls: Spin["cls"] = {};
  const removed = previous.wpl.length ? previous.wpl : previous.df!.pr;
  for (let col = 0; col < 5; col++) {
    const start = col * 5;
    let dest = start + 4;
    for (let p = dest; p >= start; p--) {
      if (previous.swp.includes(p)) {
        orl[p] = config.wild;
      } else if (!removed.includes(p)) {
        while (previous.swp.includes(dest)) dest--;
        orl[dest--] = previous.rl[p];
      }
    }
    for (let p = start; p <= dest; p++) {
      if (previous.swp.includes(p)) continue;
      (cls[col] ??= { Value: [] }).Value.push(orl[p] = draw(p));
    }
  }
  return { orl, cls };
}

/** 将 25 位掩码还原为列优先的升序坐标，重叠百搭只保留一次。 */
function positions(mask: number) {
  const cells: number[] = [];
  for (; mask; mask &= mask - 1) cells.push(31 - Math.clz32(mask & -mask));
  return cells;
}

/** 同色图案与百搭按上下左右扩张。先按图案、再按最小格号排列连通块，返回未封顶奖金（分）。 */
export function evaluate(state: Spin, unit: number) {
  const masks = new Int32Array(9);
  for (let p = 0; p < 25; p++) masks[state.rl[p]] |= 1 << p;
  const wild = masks[config.wild];
  const rates: Record<number, number[]> = {};
  let won = 0, total = 0;
  // 列内移一格不能跨越上下边缘；相邻列的同一行相差五格。
  const top = 0b00001_00001_00001_00001_00001;
  const bottom = top << 4;
  for (let symbol = 1; symbol <= 8; symbol++) {
    const normal = masks[symbol];
    if (!normal) continue;
    let remaining = normal | wild;
    while (remaining) {
      let block = remaining & -remaining;
      for (;;) {
        const adjacent = (block << 5) | (block >>> 5) | ((block & ~top) >>> 1) | ((block & ~bottom) << 1);
        const next = block | (adjacent & remaining);
        if (next === block) break;
        block = next;
      }
      remaining &= ~block;
      if (!(block & normal)) continue;
      let rest = block;
      for (let i = 0; i < 3; i++) rest &= rest - 1;
      if (!rest) continue;
      const cells = positions(block);
      const table = symbol === config.eye ? config.payouts.eye
        : symbol < config.low ? config.payouts.dragon : config.payouts.low;
      const rate = table[Math.min(cells.length - 4, table.length - 1)];
      const amount = rate * unit;
      (state.wp[symbol] ??= { Value: [] }).Value.push({ Value: cells });
      (state.cp[symbol] ??= { Value: [] }).Value.push({ Value: [amount / 100, amount / 100] });
      (rates[symbol] ??= []).push(rate);
      total += amount;
      won |= block;
    }
  }
  if (won) {
    state.wpl = positions(won);
    state.rwsp = JSON.stringify(rates).replace(/\d+(?=[,\]])/g, "$&.0");
  }
  return total;
}

/** 客户端校验串用展示金额，整元也要保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 盘面按行输出，每个中奖块单独写列行坐标和原注，MG 取本把实付奖金。 */
export function hashResult({ rl, wp, wpl }: Spin, turn: number, bet: number, payout: number) {
  let text = `${turn}:`;
  for (let i = 0; i < 5; i++) text += `${rl[i]};${rl[i+5]};${rl[i+10]};${rl[i+15]};${rl[i+20]}#`;
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  if (!wpl.length) text += suffix;
  for (const key in wp) {
    for (const block of wp[key].Value) {
      text += `R#${key}#`;
      for (const p of block.Value) text += `${Math.floor(p / 5)}${p % 5}`;
      text += `#${suffix}`;
    }
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 历史使用普通数组和 null；同图案的 sw 为首块奖金和全部块奖金，wsc 为命中格数。 */
export function historyDetail(state: Spin) {
  const { df, ci: _ci, ...spin } = state;
  const wp: Record<number, number[][]> = {}, cp: Record<number, number[][]> = {};
  const sw: Record<number, number[]> = {}, wsc: Record<number, number> = {};
  const won = state.wpl.length > 0;
  for (const key in state.wp) {
    const cells = wp[+key] = state.wp[key].Value.map(block => block.Value);
    const amounts = cp[+key] = state.cp[key].Value.map(block => block.Value);
    wsc[+key] = cells.reduce((sum, list) => sum + list.length, 0);
    sw[+key] = [amounts[0][0], amounts.reduce((sum, pair) => sum + Math.round(pair[1] * 100), 0) / 100];
  }
  return {
    ...spin,
    wp: won ? wp : null, cp: won ? cp : null, sw: won ? sw : null, wsc: won ? wsc : null,
    wpl: won ? state.wpl : null, rwsp: won ? JSON.parse(state.rwsp) as Record<number, number[]> : null,
    fstc: state.st === config.cascade ? state.fstc : null,
    cls: state.st === config.cascade
      ? Object.fromEntries(Object.entries(state.cls).map(([col, list]) => [col, list.Value])) : null,
    df: df ? {
      ...df, idh: df.idh.map(pair => pair.Value), pr: df.pr.length ? df.pr : null,
      sfs: df.sfs.length ? df.sfs : null, tfp: df.tfp.length ? df.tfp : null,
      ffcs: df.ffcs.length ? df.ffcs : null, ffcp: df.ffcp.length ? df.ffcp : null,
    } : null,
    swpb: state.swpb.length ? state.swpb : null,
    lw: null, ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
