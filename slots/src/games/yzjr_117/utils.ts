import type { RandomInt } from "../../core/baseLogic";
import type { CocktailNiteRespin, Int32List, SlotCommonResponse, UltraWinBlock } from "../../proto/117";
import { config } from "./config";

export interface Reel {
  symbols: number[];
  block?: UltraWinBlock;
}

/** 从权重表抽取索引，单格已出现夺宝时从下一项起抽取。 */
function pick(weights: readonly number[], random: RandomInt, start = 0) {
  let total = 0;
  for (let i = start; i < weights.length; i++) total += weights[i];
  let draw = random(total);
  for (let i = start; i < weights.length; i++) if ((draw -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 生成一轴的新符号。中间四轴各有一个大块，补块沿用原高度，留在盘内的块无需再抽。 */
export function rollReel(st: number, col: number, count: number, height: number, random: RandomInt): Reel {
  const { base, cascade, free } = config.weights;
  const weights = st === config.base ? base : st === config.cascade ? cascade : free;
  const symbols: number[] = [];
  let block: UltraWinBlock | undefined;
  if (height < 0) height = 2 + pick((st === config.base ? base : free).heights[col - 1], random);
  if (height) {
    const fp = col * 5 + random(count - height + 1);
    const gold = st !== config.base || random(10002) < base.gold[col - 1];
    block = { fp, lp: fp + height - 1, bt: gold ? config.gold : config.plain, ls: 1 };
  }
  let scatter = false;
  while (symbols.length < count) {
    if (block && symbols.length + col * 5 === block.fp) {
      const symbol = 2 + pick(weights.block[col - 1], random);
      for (let j = 0; j < height; j++) symbols.push(symbol);
    } else {
      const symbol = 1 + pick(weights.single[col], random, scatter ? 1 : 0);
      if (symbol === config.scatter) scatter = true;
      symbols.push(symbol);
    }
  }
  return { symbols, block };
}

/** 按绝对列优先坐标登记一个连续大块。 */
function addBlock(state: SlotCommonResponse, id: number, block: UltraWinBlock) {
  const Value: number[] = [];
  for (let p = block.fp; p <= block.lp; p++) Value.push(p);
  state.ebb[id] = block;
  state.esb[id] = { Value };
  state.nowpr[Math.floor(block.fp / 5)] -= Value.length - 1;
}

/** 保留未消除符号并向下压实。按原块编号依次补回同高块，生成客户端所需的位移和变身明细。 */
export function fill(state: SlotCommonResponse, prior: SlotCommonResponse | undefined,
  generate: (col: number, count: number, height: number) => Reel) {
  state.nowpr = [5, 5, 5, 5, 5, 5];
  if (!prior) {
    for (let col = 0; col < 6; col++) {
      const { symbols, block } = generate(col, 5, col > 0 && col < 5 ? -1 : 0);
      state.orl.push(...symbols);
      if (block) addBlock(state, col, block);
    }
  } else {
    const rs: CocktailNiteRespin = { esst: {}, espt: {}, rns: [], rnm: [], nes: {}, neb: {} };
    state.rs = rs;
    const removed = new Set(prior.ptbr);
    const height = [0, 0, 0, 0, 0, 0];
    const incoming: UltraWinBlock[] = [];
    for (const { Value } of Object.values(prior.estbr)) height[Math.floor(Value[0] / 5)] = Value.length;
    for (let col = 0; col < 6; col++) {
      const start = col * 5;
      let dest = start + 5;
      for (let p = dest - 1; p >= start; p--) if (!removed.has(p)) state.orl[--dest] = prior.rl[p];
      const { symbols, block } = generate(col, dest - start, height[col]);
      rs.rns.push({ Value: symbols });
      for (let i = 0; i < symbols.length; i++) state.orl[start + i] = symbols[i];
      if (block) incoming[col] = block;
    }
    let id = 0;
    for (const [key, block] of Object.entries(prior.eb)) {
      id = Number(key);
      const { fp, lp } = block;
      let shift = 0;
      for (let p = lp + 1; p % 5; p++) if (removed.has(p)) shift++;
      addBlock(state, id, shift ? { ...block, fp: fp + shift, lp: lp + shift } : block);
      if (shift) rs.espt[id] = { op: prior.es[id].Value, np: state.esb[id].Value };
      if (prior.orl[fp] !== prior.rl[fp]) rs.esst[id] = { os: prior.orl[fp], ns: prior.rl[fp] };
    }
    for (const { Value } of Object.values(prior.estbr)) {
      const block = incoming[Math.floor(Value[0] / 5)];
      addBlock(state, ++id, block);
      rs.neb[id] = block;
      rs.nes[id] = state.esb[id];
    }
  }
  state.now = state.nowpr.reduce((a, b) => a * b, 1);
}

/** 从最左轴按符号编号判路，连续大块只计一次，返回乘倍前奖金（分）。 */
export function evaluate(state: SlotCommonResponse, unit: number, prior?: SlotCommonResponse) {
  const { orl, ebb, esb } = state;
  const cells: Int32List[] = [];
  for (const [key, block] of Object.entries(ebb)) cells[block.fp] = esb[+key];
  const rates: Record<number, number> = {};
  const won = new Set<number>();
  const wild = new Set<number>();
  let total = 0;
  for (const symbol of orl) if (symbol === config.scatter) state.sc++;
  for (let symbol = 2; symbol < config.payouts.length; symbol++) {
    const first = orl.indexOf(symbol);
    if (first < 0 || first >= 5) continue;
    const groups: Int32List[] = [];
    let ways = 1, col = 0;
    for (; col < 6; col++) {
      const before = groups.length;
      for (let p = col * 5; p < col * 5 + 5;) {
        const cell = cells[p];
        if (orl[p] === symbol || orl[p] === config.wild) groups.push(cell ?? { Value: [p] });
        p += cell ? cell.Value.length : 1;
      }
      if (groups.length === before) break;
      ways *= groups.length - before;
    }
    if (col < 3) continue;
    const positions: number[] = [];
    for (const { Value } of groups) {
      for (const p of Value) {
        positions.push(p);
        won.add(p);
        if (orl[p] === config.wild) wild.add(Math.floor(p / 5) - 1);
      }
    }
    const rate = config.payouts[symbol][col - 3];
    const amount = unit * rate * ways;
    state.wp[symbol] = { Value: positions };
    state.bwp[symbol] = { Value: groups };
    state.snww[symbol] = ways;
    state.lw[symbol] = amount / 100;
    rates[symbol] = rate;
    total += amount;
  }
  state.rl = [...orl];
  for (const [key, block] of Object.entries(ebb)) {
    const id = +key;
    if (won.has(block.fp)) {
      if (block.bt === config.plain) {
        state.estbr[id] = esb[id];
        continue;
      }
      for (const p of esb[id].Value) {
        state.rl[p] = config.wild;
        won.delete(p);
      }
      state.eb[id] = { ...block, bt: config.plain };
    } else state.eb[id] = block;
    state.es[id] = esb[id];
  }
  // 连消收尾没有新中奖，历史仍展示上一把消除的大块。
  if (!total && prior) state.estbr = prior.estbr;
  state.ptbr = [...won];
  state.mwp = [...wild].sort((a, b) => a - b);
  state.twbm = total / 100;
  if (total) state.rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
  return total;
}

/** 将整数分格式化为校验串的展示金额，整数仍保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 使用变身前的盘面按行输出，每个中奖符号附一组列行坐标及本把总倍数。 */
export function hashResult(state: SlotCommonResponse, bet: number, payout: number) {
  const turn = Object.values(state.fstc).reduce((a, b) => a + b, 0);
  const r = state.orl;
  let text = `${turn}:`;
  for (let i = 0; i < 5; i++) text += `${r[i]};${r[i+5]};${r[i+10]};${r[i+15]};${r[i+20]};${r[i+25]}#`;
  const suffix = `MV#${decimal(bet)}#MT#${state.gm}#`;
  if (!payout) text += suffix;
  for (const [symbol, { Value }] of Object.entries(state.wp)) {
    text += `R#${symbol}#`;
    for (const p of Value) text += `${Math.floor(p / 5)}${p % 5}`;
    text += `#${suffix}`;
  }
  return `${text}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 展开 protobuf 的列表包装，保留历史接口对空对象和 null 的区分。 */
function lists(map: Record<number, Int32List>) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.Value]));
}

/** 计算历史中的阶段标记，区分主游戏、主游戏连消和免费旋转。 */
export function feature(state: Pick<SlotCommonResponse, "st" | "morl">) {
  const { st, morl } = state;
  if (st === config.base) return 0;
  if (st === config.cascade) return morl[3] < 8 ? 1 : 0;
  return (st === config.free ? morl[0] === 2 : morl[3] < 8) ? 2 : 3;
}

/** 将已结算的 Spin 投影为 BetHistory，不重新计算中奖和派彩。 */
export function historyDetail(state: SlotCommonResponse & { roundEvents?: unknown }) {
  const { rs, fs, ci: _ci, roundEvents: _roundEvents, ...data } = state;
  const win = state.twbm > 0;
  return {
    ...data,
    ft: feature(state),
    wp: win ? lists(state.wp) : null,
    bwp: win ? Object.fromEntries(Object.entries(state.bwp).map(([k, v]) => [k, v.Value.map(x => x.Value)])) : null,
    lw: win ? state.lw : null,
    snww: win ? state.snww : null,
    rwsp: win ? JSON.parse(state.rwsp) as Record<number, number> : null,
    esb: lists(state.esb), es: lists(state.es),
    estbr: Object.keys(state.estbr).length ? lists(state.estbr) : null,
    ptbr: win ? state.ptbr : null,
    mwp: state.mwp.length ? state.mwp : null,
    fstc: state.st === config.base ? null : state.fstc,
    fs: fs ? { ...fs } : null,
    rs: rs ? {
      esst: rs.esst, espt: rs.espt, rns: rs.rns.map(x => x.Value),
      rnm: rs.rnm.length ? rs.rnm : null,
      nes: Object.keys(rs.nes).length ? lists(rs.nes) : null,
      neb: Object.keys(rs.neb).length ? rs.neb : null,
    } : null,
    ab: null, fb: null, pmt: null, wbn: null, wfg: null, ocr: null, mr: null,
  };
}
