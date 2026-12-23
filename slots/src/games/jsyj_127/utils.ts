import type { RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse, type Int32List } from "../../proto/127";
import { config } from "./config";

// 仅保存在整局候选内，不是 Spin 协议或逐把历史字段。
export type State = SlotCommonResponse & { history?: { freeAt?: number } };

// 翻倍符号的票面和多格图案的高度都是停轴信息，同一编号 2 可以有不同票面。
export interface Tile {
  symbol: number;
  height: number;
  face?: number;
  blockId?: number;
}

/** 按各图案的整数出现次数抽取下标。 */
function pick(weights: readonly number[], random: RandomInt, skipScatter = false) {
  let total = 0;
  for (const weight of weights) total += weight;
  let draw = random(skipScatter ? total - weights[config.scatter] : total);
  for (let i = 0; i < weights.length; i++) {
    if (skipScatter && i === config.scatter) continue;
    if ((draw -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 前六列纵向排列，第七列为自左向右的顶轴；消除后只抽空位。 */
export function roll(free: boolean, gaps: number[] | undefined, random: RandomInt): Tile[][] {
  const weights = free ? config.freeWeights : config.mainWeights;
  const refill = free ? config.freeRefillWeights : config.refillWeights;
  const reels: Tile[][] = [];
  for (let col = 0; col < 7; col++) {
    const shape = gaps ? "1".repeat(gaps[col]) : col === 6 ? "1111" : col === 0 || col === 5
      ? "11111" : config.shapes[pick(config.shapeWeights[col - 1], random)];
    const reel: Tile[] = [];
    // 抓包中首末轴及顶轴的新盘每轴至多一个夺宝，按整轴频数先选位置。
    const single = !gaps && (col === 0 || col >= 5);
    const strip = weights[col][0];
    const scatterAt = single
      ? Math.floor(random(strip.reduce<number>((n, w) => n + w, 0)) / strip[config.scatter]) : -1;
    for (const digit of shape) {
      const height = Number(digit);
      const symbol = reel.length === scatterAt ? config.scatter
        : pick(gaps ? refill[col] : weights[col][height - 1], random, single);
      const tile: Tile = { symbol, height };
      if (symbol === config.multiplier) {
        const [min, max] = config.faces[height - 1];
        tile.face = min + random(max - min + 1);
      }
      reel.push(tile);
    }
    reels.push(reel);
  }
  return reels;
}

/** 由上一盘消除位置计算各轴要补的单格数。 */
export function vacancies(previous: State) {
  const gaps = [0, 0, 0, 0, 0, 0, previous.tptbr.length];
  for (const p of previous.ptbr) gaps[Math.floor(p / 5)]++;
  return gaps;
}

/** 记录图案的物理范围；中奖路只数一次，多格在消除时一起移走。 */
function addBlock(state: State, id: number, positions: number[]) {
  state.esb[id] = { Value: positions };
  state.ebb[id] = { fp: positions[0], lp: positions[positions.length - 1], bt: 2, ls: 1 };
}

/** 纵轴向下、顶轴向左压实；保留原图案编号、翻倍票面及出现顺序。 */
function collapse(state: State, previous: State) {
  const removed = new Set(previous.ptbr);
  const moved: number[] = [];
  for (let end = 4; end < 30; end += 5) {
    let next = end;
    for (let p = end; p > end - 5; p--) {
      if (removed.has(p)) continue;
      moved[p] = next;
      state.rl[next--] = previous.rl[p];
    }
  }
  const espt: NonNullable<State["rs"]>["espt"] = {};
  for (const [key, { Value: op }] of Object.entries(previous.es)) {
    const np = op.map((p) => moved[p]);
    if (op[0] !== np[0]) espt[+key] = { op, np };
    addBlock(state, +key, np);
  }
  for (const { Value: [p, face] } of previous.md) {
    if (moved[p] !== undefined) state.md.push({ Value: [moved[p], face] });
  }
  for (let p = 0; p < 4; p++) {
    if (previous.tptbr.includes(p)) continue;
    moved[p] = state.trl.length;
    state.trl.push(previous.trl[p]);
  }
  for (const { Value: [p, face] } of previous.tmd) {
    if (moved[p] !== undefined) state.tmd.push({ Value: [moved[p], face] });
  }
  state.rs = { espt, rns: [], trns: [] };
}

/** 先铺存留图案，再放入此次抽取的图案，生成完整盘面和掉落动画信息。 */
export function land(reels: Tile[][], previous?: State) {
  const state: State = SlotCommonResponse.create();
  if (previous) collapse(state, previous);
  let id = 0;
  for (let col = 0; col < 6; col++) {
    let p = col * 5;
    for (const { symbol, height, face, blockId } of reels[col]) {
      if (height > 1) addBlock(state, blockId ?? ++id, height === 2 ? [p, p + 1] : [p, p + 1, p + 2]);
      if (symbol === config.multiplier) state.md.push({ Value: [p, face!] });
      for (let j = 0; j < height; j++) state.rl[p++] = symbol;
    }
    if (state.rs) state.rs.rns.push({ Value: reels[col].map(({ symbol }) => symbol) });
  }
  for (const { symbol, face } of reels[6]) {
    const p = state.trl.length;
    if (symbol === config.multiplier) state.tmd.push({ Value: [p, face!] });
    state.trl.push(symbol);
    state.rs?.trns.push(symbol);
  }
  state.orl = state.rl;
  state.nowpr = [5, 6, 6, 6, 6, 5];
  for (const { fp, lp } of Object.values(state.ebb)) state.nowpr[Math.floor(fp / 5)] -= lp - fp;
  state.now = state.nowpr.reduce((product, count) => product * count, 1);
  return state;
}

/** 取展示用的无奖初盘，和实际停轴使用相同的多格展开方式。 */
export function initialBoard() {
  let p = 0;
  const faces: Readonly<Record<number, number>> = config.initialFaces;
  const reels = config.initialShapes.map((shape) => Array.from(shape, (digit) => {
    const symbol = config.initial[p];
    const height = Number(digit);
    const tile: Tile = { symbol, height };
    const face = faces[p];
    p += height;
    if (face !== undefined) tile.face = face;
    return tile;
  }));
  reels.push(config.initialTop.map((symbol) => ({ symbol, height: 1 })));
  const state = land(reels);
  state.es = state.esb;
  state.eb = state.ebb;
  state.torl = [...state.trl];
  state.tgm = config.initialTgm;
  return state;
}

/** 从首轴逐种匹配到最远连续列。顶轴参与路数，主轴展开所有物理坐标。返回本次消除奖（分）。 */
export function evaluate(state: State, unit: number) {
  const { rl, trl, esb } = state;
  const starts: Int32List[] = [];
  for (const block of Object.values(esb)) starts[block.Value[0]] = block;
  const columns: Int32List[][] = [];
  for (let col = 0; col < 6; col++) {
    const column: Int32List[] = [];
    for (let p = col * 5; p < col * 5 + 5;) {
      if (rl[p] === config.scatter) state.sc++;
      const block = starts[p] ?? { Value: [p] };
      column.push(block);
      p += block.Value.length;
    }
    columns.push(column);
  }
  for (const symbol of trl) if (symbol === config.scatter) state.sc++;
  const rates: Record<number, number> = {};
  const removed = new Set<number>();
  const topRemoved = new Set<number>();
  let amount = 0;
  for (let symbol = 3; symbol < 3 + config.payouts.length; symbol++) {
    if (!columns[0].some((block) => rl[block.Value[0]] === symbol)) continue;
    const matches: Int32List[] = [];
    const top: number[] = [];
    let ways = 1, span = 0;
    for (let col = 0; col < 6; col++) {
      let count = 0;
      for (const block of columns[col]) {
        const value = rl[block.Value[0]];
        if (value !== symbol && value !== config.wild) continue;
        matches.push(block);
        count++;
      }
      if (trl[col - 1] === symbol || trl[col - 1] === config.wild) {
        top.push(col - 1);
        count++;
      }
      if (!count) break;
      span++;
      ways *= count;
    }
    if (span < 3) continue;
    const rate = config.payouts[symbol - 3][span - 3];
    const win = unit * ways * rate;
    rates[symbol] = rate;
    state.snww[symbol] = ways;
    state.lw[symbol] = win / 100;
    amount += win;
    const positions = matches.flatMap((block) => block.Value);
    state.wp[symbol] = { Value: positions };
    state.bwp[symbol] = { Value: matches };
    if (top.length) state.twp[symbol] = { Value: top };
    for (const p of positions) removed.add(p);
    for (const p of top) topRemoved.add(p);
  }
  state.ptbr = [...removed];
  state.tptbr = [...topRemoved];
  for (const [key, block] of Object.entries(esb)) {
    if (removed.has(block.Value[0])) continue;
    state.es[+key] = block;
    state.eb[+key] = state.ebb[+key];
  }
  if (amount) state.rwsp = JSON.stringify(rates).replace(/:(\d+)/g, ":$1.0");
  return amount;
}

/** 校验串金额以分输入，整数也保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按主盘行序写入图案，逐奖写入列行坐标；顶轴只参与判奖。 */
export function hashResult(state: State, bet: number, payout: number) {
  const turn = Object.values(state.fstc).reduce((sum, n) => sum + n, 0);
  let result = `${turn}:`;
  const { rl, wp } = state;
  for (let i = 0; i < 5; i++) {
    result += `${rl[i]};${rl[i+5]};${rl[i+10]};${rl[i+15]};${rl[i+20]};${rl[i+25]}#`;
  }
  const suffix = `MV#${decimal(bet)}#MT#${state.tgm || 1}#`;
  if (!state.ptbr.length) result += suffix;
  for (const [symbol, list] of Object.entries(wp)) {
    result += `R#${symbol}#`;
    for (const p of list.Value) result += `${Math.floor(p / 5)}${p % 5}`;
    result += `#${suffix}`;
  }
  return `${result}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 将生成协议里的列表包装转换为历史的普通位置数组。 */
function lists(map: State["wp"]) {
  return Object.fromEntries(Object.entries(map).map(([key, list]) => [key, list.Value]));
}

/** 只投影已结算的结果；整盘无大图案返回 null，最后一块刚被清除则返回空对象。 */
export function historyDetail(state: State) {
  const { wire124, ci, history, rs, fs, ...detail } = state;
  const blocks = Object.keys(state.esb).length > 0;
  const win = state.ptbr.length > 0;
  return {
    ...detail,
    wp: win ? lists(state.wp) : null,
    lw: win ? state.lw : null,
    twp: state.tptbr.length ? lists(state.twp) : null,
    bwp: win ? Object.fromEntries(Object.entries(state.bwp).map(([key, list]) =>
      [key, list.Value.map((block) => block.Value)])) : null,
    snww: win ? state.snww : null,
    rwsp: win ? JSON.parse(state.rwsp) as Record<number, number> : null,
    esb: blocks ? lists(state.esb) : null,
    ebb: blocks ? state.ebb : null,
    es: blocks ? lists(state.es) : null,
    eb: blocks ? state.eb : null,
    ptbr: win ? state.ptbr : null,
    tptbr: state.tptbr.length ? state.tptbr : null,
    torl: null,
    md: state.md.length ? state.md.map((item) => item.Value) : null,
    tmd: state.tmd.length ? state.tmd.map((item) => item.Value) : null,
    rs: rs ? { espt: rs.espt, rns: rs.rns.map((item) => item.Value), trns: rs.trns, rnebk: null } : null,
    fs: fs ?? null,
    fstc: state.st === config.base ? null : state.fstc,
    ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
