import type { RandomInt } from "../../core/baseLogic";
import type { GaneshaFortuneRespin, Int32List, SlotCommonResponse as Spin } from "../../proto/75";
import { config } from "./config";

export type Board = Pick<Spin, "orl" | "trl" | "ebb" | "rs">;
type Weights = (typeof config.weights)["base" | "free"];

/** 按非负整数频数选取一个下标，随机源的上界不包含在取值范围内。 */
function pick(weights: readonly number[], random: RandomInt) {
  let sum = 0;
  for (const weight of weights) sum += weight;
  let draw = random(sum);
  for (let i = 0; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 新转时按列生成主盘和顶轴，只有中间四轴的连块占用一个中奖位置。 */
function roll(weights: Weights, random: RandomInt): Board {
  const orl: number[] = [], trl: number[] = [];
  const ebb: Spin["ebb"] = {};
  let id = 0;
  for (let col = 0; col <= 6; col++) {
    const reel = col === 6 ? trl : orl;
    const layouts = col === 6 ? config.topShapes : config.shapes;
    const layout = layouts[pick(weights.layout[col], random)];
    for (const size of layout) {
      const symbol = pick(weights.symbols[col], random);
      const fp = reel.length, lp = fp + Number(size) - 1;
      if (col > 0 && col < 5 && lp > fp) {
        const silver = symbol !== config.scatter && random(1000) < weights.silver[col - 1];
        ebb[++id] = { fp, lp, bt: silver ? 1 : 2, ls: silver ? 2 : 1 };
      }
      for (let i = fp; i <= lp; i++) reel.push(symbol);
    }
    if (col === 0 || col === 5) {
      const chance = weights.edgeScatter[col === 0 ? 0 : 1];
      if (chance && random(weights.samples) < chance) orl[col * 5 + random(5)] = config.scatter;
    }
  }
  return { orl, trl, ebb };
}

/** 取一个合并符号占用的全部列优先坐标，首尾都包含。 */
function positions(fp: number, lp: number) {
  const result: number[] = [];
  for (let i = fp; i <= lp; i++) result.push(i);
  return result;
}

/** 主盘向下压实，顶轴向左压实。仅空位和银框变换抽取新符号，金框沿用上把结算出的百搭。 */
export function fall(
  previous: Spin,
  draw: (col: number, position: number, transform: boolean) => number,
): Board {
  const orl = new Array<number>(30);
  const trl = previous.trl.filter((_, i) => !previous.tptbr.includes(i));
  const ebb: Spin["ebb"] = {};
  const rs: GaneshaFortuneRespin = { espt: {}, esst: {}, bweb: {}, rns: [], trns: [] };
  const shifted = new Array<number>(30);
  for (let col = 0; col < 6; col++) {
    const start = col * 5;
    let target = start + 5;
    for (let p = target - 1; p >= start; p--) {
      if (previous.ptbr.includes(p)) continue;
      shifted[p] = --target;
      orl[target] = previous.rl[p];
    }
    const Value: number[] = [];
    for (let p = start; p < target; p++) Value.push(orl[p] = draw(col, p, false));
    rs.rns.push({ Value });
  }
  while (trl.length < 4) {
    const symbol = draw(6, trl.length, false);
    rs.trns.push(symbol);
    trl.push(symbol);
  }
  for (const key in previous.eb) {
    const id = Number(key);
    const old = previous.ebb[id];
    const fp = shifted[old.fp], lp = shifted[old.lp];
    ebb[id] = { ...previous.eb[id], fp, lp };
    if (fp !== old.fp) rs.espt[id] = { op: previous.esb[id].Value, np: positions(fp, lp) };
    if (old.bt !== 1 || (previous.eb[id].ls === old.ls && previous.eb[id].bt === old.bt)) continue;
    const os = previous.orl[old.fp];
    const ns = old.ls === 2 ? draw(Math.floor(fp / 5), fp, true) : config.wild;
    if (ns === config.wild) rs.bweb[id] = { ...old, ls: 0 };
    rs.esst[id] = { os, ns };
    orl.fill(ns, fp, lp + 1);
  }
  return { orl, trl, ebb, rs };
}

/** 按轴收集同图案与百搭，合并块只计一路，顶轴坐标独立于主盘。返回未乘倍的整数分。 */
function ways(state: Spin, symbol: number, unit: number, starts: Int32List[], rates: Record<number, number>) {
  const main: number[] = [], top: number[] = [], groups: Int32List[] = [];
  let count = 1, col = 0;
  for (; col < 6; col++) {
    let hits = 0;
    for (let p = col * 5; p < col * 5 + 5;) {
      const block = starts[p];
      const value = state.orl[p];
      if (value === symbol || value === config.wild) {
        hits++;
        groups.push(block ?? { Value: [p] });
        if (block) main.push(...block.Value);
        else main.push(p);
      }
      p += block?.Value.length ?? 1;
    }
    const above = state.trl[col - 1];
    if (above === symbol || above === config.wild) {
      hits++;
      top.push(col - 1);
    }
    if (!hits) break;
    count *= hits;
  }
  if (col < 3) return 0;
  const rate = config.payouts[symbol][col - 3];
  const win = rate * count * unit;
  rates[symbol] = rate;
  state.wp[symbol] = { Value: main };
  state.bwp[symbol] = { Value: groups };
  if (top.length) state.twp[symbol] = { Value: top };
  state.snww[symbol] = count;
  state.lw[symbol] = win / 100;
  return win;
}

/** 用变换前盘面计奖，再更新框层级和消除位置。返回含免费倍数的分值与实际夺宝数。 */
export function evaluate(state: Spin, board: Board, unit: number, free: boolean) {
  const { orl, trl, ebb } = board;
  state.orl = state.rl = orl;
  state.trl = trl;
  state.ebb = ebb;
  if (board.rs) state.rs = board.rs;
  state.nowpr = [5, 6, 6, 6, 6, 5];
  const starts: Int32List[] = [];
  let scatter = 0;
  for (const symbol of orl) if (symbol === config.scatter) scatter++;
  for (const symbol of trl) if (symbol === config.scatter) scatter++;
  for (const key in ebb) {
    const id = Number(key);
    const { fp, lp } = ebb[id];
    starts[fp] = state.esb[id] = { Value: positions(fp, lp) };
    state.nowpr[Math.floor(fp / 5)] -= lp - fp;
    if (orl[fp] === config.scatter) scatter -= lp - fp;
    if (free && orl[fp] === config.wild) state.esm[id] = lp - fp + 1;
  }
  state.now = state.nowpr.reduce((a, b) => a * b, 1);
  const rates: Record<number, number> = {};
  let total = 0;
  for (let symbol = 2; symbol < config.payouts.length; symbol++) {
    if (orl.lastIndexOf(symbol, 4) < 0) continue;
    total += ways(state, symbol, unit, starts, rates);
  }
  state.wml = free ? config.multiplier : 1;
  if (!total) {
    state.eb = ebb;
    state.es = state.esb;
    return { scatter, payout: 0 };
  }
  state.rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
  const remove = new Set<number>();
  for (const key in state.wp) {
    const symbol = Number(key);
    for (const p of state.wp[symbol].Value) remove.add(p);
    for (const p of state.twp[symbol]?.Value ?? []) if (!state.tptbr.includes(p)) state.tptbr.push(p);
  }
  for (const key in ebb) {
    const id = Number(key);
    const block = ebb[id];
    const { fp, lp, bt, ls } = block;
    const hit = remove.has(fp);
    if (hit && bt === 2) {
      if (state.esm[id]) state.wml *= state.esm[id];
      continue;
    }
    state.es[id] = state.esb[id];
    state.eb[id] = block;
    if (!hit) continue;
    for (let p = fp; p <= lp; p++) remove.delete(p);
    if (ls === 2) {
      state.eb[id] = { ...block, ls: 1 };
      state.ptbrp.push(...state.esb[id].Value);
    } else {
      state.eb[id] = { ...block, bt: 2 };
      if (state.rl === orl) state.rl = orl.slice();
      state.rl.fill(config.wild, fp, lp + 1);
    }
  }
  state.ptbr = [...remove];
  return { scatter, payout: total * state.wml };
}

/** 按历史要求将整数分写成至少一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 校验串只展示变换后的主盘和主盘中奖坐标，MG 为实际派彩，MT 固定为 1。 */
export function hashResult(state: Spin, bet: number, payout: number) {
  let text = `${Object.values(state.fstc).reduce((sum, n) => sum + n, 0)}:`;
  const { rl, wp } = state;
  for (let p = 0; p < 5; p++) {
    text += `${rl[p]};${rl[p+5]};${rl[p+10]};${rl[p+15]};${rl[p+20]};${rl[p+25]}#`;
  }
  const stake = `MV#${decimal(bet)}#MT#1#`;
  if (!payout) text += stake;
  for (const key in wp) {
    text += `R#${key}#`;
    for (const p of wp[Number(key)].Value) text += `${Math.floor(p / 5)}${p % 5}`;
    text += `#${stake}`;
  }
  return text + `MG#${payout ? decimal(payout) : "0"}#`;
}

/** 将协议列表从 protobuf 包装还原成历史中的数字数组。 */
function lists(map: Spin["wp"]) {
  return Object.fromEntries(Object.entries(map).map(([id, list]) => [id, list.Value]));
}

/** 历史按 JSON 约定区分无框的 null 和最后一个框刚被移除时的空对象。 */
export function historyDetail(state: Spin) {
  const { rs, fs } = state;
  const blocks = Object.keys(state.ebb).length > 0;
  const win = state.tw > 0;
  return {
    ...state,
    wp: win ? lists(state.wp) : null,
    bwp: win ? Object.fromEntries(Object.entries(state.bwp).map(([id, v]) =>
      [id, v.Value.map((block) => block.Value)])) : null,
    lw: win ? state.lw : null,
    snww: win ? state.snww : null,
    twp: state.tptbr.length ? lists(state.twp) : null,
    tptbr: state.tptbr.length ? state.tptbr : null,
    ptbr: win ? state.ptbr : null,
    ptbrp: win ? state.ptbrp : null,
    torl: null,
    ebb: blocks ? state.ebb : null,
    esb: blocks ? lists(state.esb) : null,
    eb: blocks ? state.eb : null,
    es: blocks ? lists(state.es) : null,
    esm: Object.keys(state.esm).length ? state.esm : null,
    rs: rs ? { ...rs, rns: rs.rns.map((list) => list.Value) } : null,
    fs: fs ?? null,
    fstc: state.st === config.base ? null : state.fstc,
    rwsp: win ? JSON.parse(state.rwsp) as Record<string, number> : null,
    ab: null, pmt: null, fb: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}

/** 续转只对空位和银框取随机数，初转重新生成完整盘面。 */
export function rollBoard(previous: Spin, random: RandomInt) {
  const weights = previous.nst === config.free || previous.nst === config.freeCascade
    ? config.weights.free : config.weights.base;
  if (!isCascade(previous.nst)) return roll(weights, random);
  return fall(previous, (col, _, transform) => pick(transform ? weights.transform : weights.drops[col], random));
}

/** 两种连消状态都必须继承上把未消除的图案。 */
export function isCascade(st: number) {
  return st === config.cascade || st === config.freeCascade;
}
