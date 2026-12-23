import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse as Spin, TreasuresAztecRespin, UltraWinBlock } from "../../proto/87";
import { config } from "./config";

export type Board = Pick<Spin, "orl" | "torl" | "ebb" | "rs">;

/** 按整数频数抽下标；多格符号跳过百搭，边轴有夺宝后只抽普通图案。 */
function pick(weights: readonly number[], random: RandomInt, start = 0) {
  let total = 0;
  for (let i = start; i < weights.length; i++) total += weights[i];
  let ticket = random(total);
  for (let i = start; i < weights.length; i++) if ((ticket -= weights[i]) < 0) return i;
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 银框有两次变换机会，普通大符号没有保护。 */
export function block(fp: number, lp: number, silver: boolean): UltraWinBlock {
  return { fp, lp, bt: silver ? 1 : 2, ls: silver ? 2 : 1 };
}

/** 按轴抽块高、符号和银框；附加轴从左到右对应第 2 至 5 轴。 */
export function rollBoard(free: boolean, random: RandomInt): Board {
  const reels = free ? config.freeReels : config.baseReels;
  const ebb: Spin["ebb"] = {};
  const orl: number[] = [];
  let id = 0;
  for (let col = 0; col < 6; col++) {
    const edge = col === 0 || col === 5;
    const shape = edge ? "11111" : config.shapes[pick(reels.shapes[col - 1], random)];
    let hasScatter = false;
    for (const digit of shape) {
      const height = Number(digit);
      const symbol = pick(reels.symbols[col], random, edge && hasScatter ? 2 : height > 1 ? 1 : 0);
      if (symbol === config.scatter) hasScatter = true;
      if (height > 1) {
        const silver = symbol !== config.scatter && random(100) < reels.silver;
        ebb[++id] = block(orl.length, orl.length + height - 1, silver);
      }
      for (let j = 0; j < height; j++) orl.push(symbol);
    }
  }
  const torl = Array.from({ length: 4 }, () => pick(reels.symbols[6], random));
  return { orl, torl, ebb };
}

/** 展开连续块的全部格号；判路只计一块，消除和动画需要全部格号。 */
function positions({ fp, lp }: UltraWinBlock) {
  return Array.from({ length: lp - fp + 1 }, (_, i) => fp + i);
}

/** 竖轴向下、顶轴向左压实。只为新空格和银转金抽图案，块号在整条连消中不变。 */
export function fall(previous: Spin, draw: (col: number, pos: number, gold: boolean) => number): Board {
  const rs: TreasuresAztecRespin = { esst: {}, espt: {}, rns: [], trns: [], bweb: {} };
  const orl = new Array<number>(30);
  const removed = new Set(previous.ptbr);
  for (let col = 0; col < 6; col++) {
    const start = col * 5;
    let write = start + 5;
    for (let i = write - 1; i >= start; i--) {
      if (!removed.has(i)) orl[--write] = previous.rl[i];
    }
    const Value: number[] = [];
    for (let i = start; i < write; i++) Value.push((orl[i] = draw(col, i, false)));
    rs.rns.push({ Value });
  }
  const ebb: Spin["ebb"] = {};
  for (const key in previous.eb) {
    const after = previous.eb[key];
    const before = previous.ebb[key];
    let shift = 0;
    for (let i = after.lp + 1; i % 5 !== 0; i++) if (removed.has(i)) shift++;
    const fp = after.fp + shift, lp = after.lp + shift;
    ebb[key] = { ...after, fp, lp };
    if (shift) rs.espt[key] = { op: previous.es[key].Value, np: positions(ebb[key]) };
    if (before.bt === after.bt && before.ls === after.ls) continue;
    const os = previous.orl[before.fp];
    const ns = after.bt === 1 ? draw(Math.floor(fp / 5), fp, true) : config.wild;
    rs.esst[key] = { os, ns };
    if (ns === config.wild) rs.bweb[key] = { ...before, ls: 0 };
    orl.fill(ns, fp, lp + 1);
  }
  const torl = previous.trl.filter((_, i) => !previous.tptbr.includes(i));
  while (torl.length < 4) {
    const symbol = draw(6, torl.length, false);
    torl.push(symbol);
    rs.trns.push(symbol);
  }
  return { orl, torl, ebb, rs };
}

/** 正式连消随机源；补入主轴的符号都是独立单格。 */
export function refill(previous: Spin, random: RandomInt) {
  return fall(previous, (col, _, gold) => pick(gold ? config.gold : config.refill[col], random));
}

/** 从原盘建立每个多格符号的几何、各轴有效路数与夺宝数。 */
export function layout(state: Spin, board: Board) {
  const { orl, torl, ebb } = board;
  state.orl = state.rl = orl;
  state.torl = state.trl = torl;
  state.ebb = ebb;
  state.rs = board.rs;
  const nowpr = [5, 6, 6, 6, 6, 5];
  let sc = 0;
  for (const symbol of orl) if (symbol === config.scatter) sc++;
  for (const symbol of torl) if (symbol === config.scatter) sc++;
  for (const id in ebb) {
    const e = ebb[id];
    state.esb[id] = { Value: positions(e) };
    nowpr[Math.floor(e.fp / 5)] -= e.lp - e.fp;
    if (orl[e.fp] === config.scatter) sc -= e.lp - e.fp;
  }
  state.sc = sc;
  state.nowpr = nowpr;
  state.now = nowpr.reduce((product, n) => product * n, 1);
  state.eb = ebb;
  state.es = state.esb;
}

/** 只在原盘上判最长连续路，返回未乘连消倍数的分值；独立保留主轴与顶轴中奖位置。 */
export function evaluate(state: Spin, unit: number) {
  const { orl, torl, ebb } = state;
  const blocks: Record<number, number[]> = {};
  for (const id in ebb) blocks[ebb[id].fp] = state.esb[id].Value;
  const rates: Record<number, number> = {};
  const main = new Set<number>(), top = new Set<number>();
  let win = 0;
  // 同一百搭可以参与多种中奖。协议按图案号升序合并消除列表，保留第一次出现的顺序。
  for (let symbol = 2; symbol < config.payouts.length + 2; symbol++) {
    const first = orl.indexOf(symbol);
    if (first < 0 || first >= 5) continue;
    const wp: number[] = [], twp: number[] = [];
    const bwp: Spin["bwp"][number]["Value"] = [];
    let ways = 1, col = 0;
    for (; col < 6; col++) {
      let matches = 0;
      for (let i = col * 5; i < col * 5 + 5;) {
        const cells = blocks[i];
        if (orl[i] === symbol || orl[i] === config.wild) {
          matches++;
          const Value = cells ?? [i];
          bwp.push({ Value });
          wp.push(...Value);
        }
        i += cells?.length ?? 1;
      }
      if (torl[col - 1] === symbol || torl[col - 1] === config.wild) {
        twp.push(col - 1);
        matches++;
      }
      if (!matches) break;
      ways *= matches;
    }
    if (col < 3) continue;
    rates[symbol] = config.payouts[symbol - 2][col - 3];
    const cents = unit * ways * rates[symbol];
    win += cents;
    state.lw[symbol] = cents / 100;
    state.snww[symbol] = ways;
    state.wp[symbol] = { Value: wp };
    state.bwp[symbol] = { Value: bwp };
    if (twp.length) state.twp[symbol] = { Value: twp };
    for (const p of wp) main.add(p);
    for (const p of twp) top.add(p);
  }
  if (!win) return 0;
  state.rwsp = JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0");
  state.eb = {};
  state.es = {};
  for (const id in ebb) {
    const e = ebb[id];
    if (!main.has(e.fp)) state.eb[id] = e;
    else {
      if (e.bt !== 1) continue;
      for (const p of state.esb[id].Value) main.delete(p);
      if (e.ls === 2) {
        state.ptbrp.push(...state.esb[id].Value);
        state.eb[id] = { ...e, ls: 1 };
      } else {
        // 金框本把仍按原图案付奖，显示盘先变百搭，下一把才参与替代。
        if (state.rl === orl) state.rl = orl.slice();
        state.rl.fill(config.wild, e.fp, e.lp + 1);
        state.eb[id] = { ...e, bt: 2 };
      }
    }
    state.es[id] = state.esb[id];
  }
  state.ptbr = [...main];
  state.tptbr = [...top];
  return win;
}

/** 只有连消已结束才发放首次免费或加转次数。 */
export function freeAward(scatter: number, won: boolean) {
  return !won && scatter >= config.trigger
    ? config.freeSpins + (scatter - config.trigger) * config.extraSpins : 0;
}

/** 先处理当前旋转的连消，再决定是否消费一次免费旋转。 */
export function nextStage(free: boolean, won: boolean, remaining: number) {
  if (won) return free ? config.freeDrop : config.drop;
  return remaining ? config.free : config.base;
}

/** ngml 表示下一次换盘的倍率，连消的实际倍率由本轮 gml 另行递增。 */
export function nextMultiplier(nst: number, free: boolean, current: number) {
  if (nst === config.free) return free ? current : config.freeStep;
  return nst === config.freeDrop ? config.freeStep : 1;
}

/** 校验串中的展示金额至少保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 盘面按行、中奖按图案号输出，仅主轴计坐标，附加轴已计入路数。 */
export function hashResult(state: Spin, bet: number, payout: number) {
  let result = `${Object.values(state.fstc).reduce((sum, n) => sum + n, 0)}:`;
  for (let row = 0; row < 5; row++) {
    for (let p = row; p < 30; p += 5) result += `${state.orl[p]}${p < 25 ? ";" : "#"}`;
  }
  const suffix = `MV#${decimal(bet)}#MT#${state.gml}#`;
  if (!payout) result += suffix;
  for (const symbol in state.wp) {
    result += `R#${symbol}#`;
    for (const p of state.wp[symbol].Value) result += `${Math.floor(p / 5)}${p % 5}`;
    result += `#${suffix}`;
  }
  return `${result}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 展示等级按当把实付奖金与基础投注之比计算。 */
export function winTier(payout: number, bet: number) {
  const { mw, bw, mgw, smgw } = config.thresholds;
  return payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
}

/** 去掉 protobuf 的列表包装，保留历史中的空映射与空列表。 */
function lists(map: Spin["wp"]) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.Value]));
}

/** 将已判奖盘面投影为历史字段，不从金额反算盘面。 */
export function panelDetail(state: Spin) {
  const { orl, rl, torl, trl, now, nowpr, sc, ebb, eb, ptbr, ptbrp, tptbr, rs } = state;
  const won = ptbr.length > 0;
  return {
    orl, rl, torl, trl, now, nowpr, sc, ebb, eb,
    esb: lists(state.esb), es: lists(state.es),
    wp: won ? lists(state.wp) : null,
    twp: tptbr.length ? lists(state.twp) : null,
    bwp: won ? Object.fromEntries(Object.entries(state.bwp).map(([k, v]) => [k, v.Value.map(x => x.Value)])) : null,
    lw: won ? state.lw : null,
    snww: won ? state.snww : null,
    rwsp: won ? JSON.parse(state.rwsp) as Record<number, number> : null,
    ptbr: won ? ptbr : null,
    ptbrp: won ? ptbrp : null,
    tptbr: tptbr.length ? tptbr : null,
    rs: rs ? { ...rs, rns: rs.rns.map(x => x.Value) } : null,
  };
}
