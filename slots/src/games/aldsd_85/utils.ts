import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse } from "../../proto/85";
import { config } from "./config";

/** 从未被屏蔽的符号中按整数权重抽取一个。 */
function pick(weights: readonly number[], excluded: number, random: RandomInt) {
  let total = 0;
  for (let i = 0; i < weights.length; i++) if (!(excluded & (1 << i))) total += weights[i];
  let ticket = random(total);
  for (let i = 0; i < weights.length; i++) {
    if (!(excluded & (1 << i)) && (ticket -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM");
}

/** 主局每轴不重复，许愿轴全为百搭且其余轴无特殊符号。免费局允许普通符号少量重复。 */
export function rollBoard(ft: number | undefined, random: RandomInt) {
  const reels = ft === undefined ? config.baseWeights : config.freeWeights[ft];
  let stacks = ft === undefined ? pick(config.stackWeights, 0, random) : 0;
  const board: number[] = [];
  const blocked = stacks ? 3 : 0;
  for (let col = 0; col < 5; col++) {
    if (stacks && random(5 - col) < stacks) {
      board.push(0, 0, 0);
      stacks--;
      continue;
    }
    let used = blocked;
    for (let row = 0; row < 3; row++) {
      const symbol = pick(reels[col], used, random);
      board.push(symbol);
      if (ft === undefined || symbol < 2 || row === 2 || random(100) !== 0) used |= 1 << symbol;
    }
  }
  return board;
}

/** 按左起连续轴求路数，同时保留不含百搭的路数。纯百搭单独付一次。 */
function ways(rl: number[], symbol: number) {
  let count = 1,
    natural = 1,
    pure = 1,
    columns = 0,
    realColumns = 0,
    realColumn = -1;
  for (let start = 0; start < 15; start += 3) {
    let same = 0,
      wild = 0;
    for (let i = start; i < start + 3; i++) {
      if (rl[i] === config.wild) wild++;
      else if (rl[i] === symbol) same++;
    }
    if (!same && !wild) break;
    if (same) {
      realColumns++;
      realColumn = columns;
    }
    count *= same + wild;
    natural *= same;
    pure *= wild;
    columns++;
  }
  if (symbol !== config.wild) count -= pure;
  if (columns < 3 || !count) return;
  // 仅有一轴含本符号时，该轴的百搭只构成已独立计奖的纯百搭路。
  const omit = pure && realColumns === 1 ? realColumn : -1;
  const positions: number[] = [];
  for (let i = 0; i < columns * 3; i++) {
    if (rl[i] === symbol || (rl[i] === config.wild && Math.floor(i / 3) !== omit))
      positions.push(i);
  }
  return { count, natural, positions, rate: config.payouts[symbol][columns - 2] };
}

/** 生成协议金额文本，整数保留一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 盘面按行、中奖位置按列编码。夺宝放最后，空奖时 MT 取当前免费倍率。 */
function hashResult(state: SlotCommonResponse, turn: number, bet: number, payout: number) {
  const { rl, wp, lw, lwm } = state;
  let result = `${turn}:`;
  for (let i = 0; i < 3; i++)
    result += `${rl[i]};${rl[i + 3]};${rl[i + 6]};${rl[i + 9]};${rl[i + 12]}#`;
  const stake = `MV#${decimal(bet)}#MT#`;
  if (!payout) result += `${stake}${state.fs?.m?.Value ?? 1}#`;
  for (let i = 0; i <= config.payouts.length; i++) {
    if (i === config.scatter) continue;
    const symbol = i === config.payouts.length ? config.scatter : i;
    if (!wp[symbol]) continue;
    result += `R#${symbol}#`;
    for (const pos of wp[symbol].Value) result += `${Math.floor(pos / 3)}${pos % 3}`;
    result += `#${stake}${lwm[symbol] > lw[symbol] ? 2 : 1}#`;
  }
  return `${result}MG#${payout ? decimal(payout) : "0"}#`;
}

/** 结算已生成的盘面，将奖项写入响应，返回整数分。选择把只展示触发盘。 */
export function evaluate(state: SlotCommonResponse, unit: number, turn: number) {
  const { rl, st, fs, wp, lw, lwm } = state;
  const swc: number[] = [];
  if (st === config.base) {
    for (let i = 0; i < 15; i += 3) {
      if (!rl[i] && !rl[i + 1] && !rl[i + 2]) {
        if (!swc.length) swc.push(0, 0, 0, 0, 0);
        swc[i / 3] = 1;
      }
    }
  }
  const wm = swc.length ? 1 : 2;
  state.twf = { swc, wm };
  const rates: Record<number, number> = {};
  let total = 0;
  if (st !== config.selection) {
    state.orl = rl;
    const scatter: number[] = [];
    for (let i = 0; i < rl.length; i++) if (rl[i] === config.scatter) scatter.push(i);
    state.sc = scatter.length;
    if (st === config.base && scatter.length >= 2) {
      const rate = config.payouts[config.scatter][scatter.length - 2];
      rates[config.scatter] = rate;
      wp[config.scatter] = { Value: scatter };
      total = rate * unit;
      lw[config.scatter] = total / 100;
    }
    for (let symbol = 0; symbol < config.payouts.length; symbol++) {
      if (symbol === config.scatter) continue;
      const win = ways(rl, symbol);
      if (!win) continue;
      const { count, natural, rate, positions } = win;
      const base = unit * rate;
      const amount = base * (natural + (count - natural) * wm);
      rates[symbol] = rate;
      wp[symbol] = { Value: positions };
      lw[symbol] = (base * count) / 100;
      if (wm > 1) lwm[symbol] = amount / 100;
      total += amount;
    }
  }
  if (total && fs?.m) state.twbm = { Value: total / 100 };
  const payout = total * (fs?.m?.Value ?? 1);
  const bet = unit * config.baseBet;
  const { mw, bw, mgw, smgw } = config.thresholds;
  state.gwt =
    payout >= bet * smgw
      ? 4
      : payout >= bet * mgw
        ? 3
        : payout >= bet * bw
          ? 2
          : payout >= bet * mw
            ? 1
            : -1;
  state.rwsp = total ? JSON.stringify(rates).replace(/:(\d+)(?=[,}])/g, ":$1.0") : "";
  state.hashr = hashResult(state, turn, bet, payout);
  return payout;
}

/** 仅用已结算的基础奖和倍增奖还原历史附加的路数、含百搭与普通分项，不再判盘。 */
export function historyDetail(state: SlotCommonResponse) {
  const { fs, twf, lw, lwm } = state;
  const rwsp: Record<number, number> | null = state.rwsp ? JSON.parse(state.rwsp) : null;
  const wp: Record<number, number[]> = {},
    snww: Record<number, number> = {};
  const wslw: Record<number, number[][]> = {};
  let hasWays = false;
  for (const key of Object.keys(state.wp)) {
    const k = Number(key);
    wp[k] = state.wp[k].Value;
    if (k === config.scatter) continue;
    hasWays = true;
    const prize = Math.round(state.cs * 100) * state.ml * rwsp![k];
    const base = Math.round(lw[k] * 100);
    const doubled = (Math.round((lwm[k] ?? lw[k]) * 100) - base) / prize;
    const ordinary = base / prize - doubled;
    snww[k] = base / prize;
    const parts: number[][] = [];
    if (doubled) parts.push([1, doubled, (2 * doubled * prize) / 100]);
    if (ordinary) parts.push([0, ordinary, (ordinary * prize) / 100]);
    wslw[k] = parts;
  }
  return {
    ...state,
    wp: rwsp ? wp : null,
    lw: rwsp ? lw : null,
    lwm: hasWays && twf?.wm === 2 ? lwm : null,
    snww: hasWays ? snww : null,
    wslw: hasWays ? wslw : null,
    rwsp,
    orl: state.orl.length ? state.orl : null,
    twbm: state.twbm?.Value ?? null,
    twf: twf ? { wm: twf.wm, swc: twf.swc.length ? twf.swc : null } : null,
    fs: fs
      ? {
          ...fs,
          m: fs.m?.Value ?? null,
          swp: fs.swp.length ? fs.swp : null,
          nswp: fs.nswp.length ? fs.nswp : null,
        }
      : null,
    fstc: state.st === config.base ? null : state.fstc,
    pmt: null,
    ab: null,
    fb: null,
    wbn: null,
    wfg: null,
    ocr: null,
    mr: null,
  };
}
