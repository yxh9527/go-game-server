import type { RandomInt } from "../../core/baseLogic";
import { SlotCommonResponse } from "../../proto/67";
import { config } from "./config";

/** 判断符号是否为可选球员，排除非整数选项。 */
export function isPlayer(symbol: number) {
  return Number.isInteger(symbol) && symbol >= config.players[0] && symbol <= config.players[4];
}

/** 按权重取下标，最后一格需要避免意外触发中轴四连。 */
function pick(weights: readonly number[], total: number, random: RandomInt, start = 0, skip = -1) {
  let n = random(skip < 0 ? total : total - weights[skip]);
  for (let i = start; i < weights.length; i++) {
    if (i !== skip && (n -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM_INT");
}

/** 生成转换前的盘面。按轴安排夺宝与百搭，免费盘只保留所选球员。 */
export function rollBoard(player: number, random: RandomInt) {
  const stack = player ? 0 : pick(config.stack, config.stack.reduce<number>((a, b) => a + b, 0), random);
  const reels = player ? config.freeWeights : stack ? config.stackWeights : config.baseWeights;
  const rl: number[] = [];
  for (let col = 0; col < reels.length; col++) {
    if (col === 2 && stack) {
      const symbol = config.players[stack - 1];
      rl.push(symbol, symbol, symbol, symbol);
      continue;
    }
    const weights: readonly number[] = reels[col];
    const scatter = weights[config.scatter];
    const wild = weights[config.wild];
    const total = weights.reduce((sum, w) => sum + w, 0);
    // 主转第三轴还观察到 59 个首尾双百搭窗口，这些窗口没有夺宝。
    const pairs = !player && !stack && col === 2 ? config.doubleWild : 0;
    const singleTotal = total - pairs * 4;
    const doubleWild = pairs > 0 && random(total) >= singleTotal;
    const scRow = scatter && !doubleWild ? Math.floor(random(singleTotal) / scatter) : -1;
    const wildRow = wild && !doubleWild ? Math.floor(random(singleTotal) / (wild - pairs * 2)) : -1;
    // 两种特殊符号落在同一行时，百搭从另外三行等概率选择。
    const wildAt = wildRow < 4 && wildRow === scRow && wildRow >= 0
      ? (wildRow + 1 + random(3)) % 4 : wildRow;
    for (let row = 0; row < 4; row++) {
      if (row === scRow) rl.push(config.scatter);
      else if (row === wildAt || (doubleWild && (row === 0 || row === 3))) rl.push(config.wild);
      else {
        // 普通盘的中轴四连已由 stack 分层抽取，不在散格里重复触发。
        const skip = !player && col === 2 && row === 3 && isPlayer(rl[8]) &&
          rl[8] === rl[9] && rl[8] === rl[10] ? rl[8] : -1;
        const symbol = pick(weights, total - scatter - wild, random, 2, skip);
        rl.push(player && symbol === config.players[0] ? player : symbol);
      }
    }
  }
  return rl;
}

/** 先完成主转球员转换，再从首轴沿每条线取最长连续匹配；金额单位为分。 */
export function evaluate(symbols: number[], unit: number, st: number) {
  const state = SlotCommonResponse.create();
  state.rl = symbols;
  let payout = 0;
  if (st === config.selection) return { state, payout };
  const middle = symbols[8];
  if (st === config.base && isPlayer(middle) && symbols[9] === middle &&
      symbols[10] === middle && symbols[11] === middle) {
    state.ss = middle;
    state.orl = symbols;
    state.rl = symbols.map((symbol, pos) => {
      if (!isPlayer(symbol)) return symbol;
      state.stp.push(pos);
      return middle;
    });
  }
  const rates: Record<number, number> = {};
  for (const [index, line] of config.lines.entries()) {
    const symbol = state.rl[line[0]];
    let count = 1;
    while (count < line.length) {
      const next = state.rl[line[count]];
      if (next !== symbol && next !== config.wild) break;
      count++;
    }
    if (count < 3) continue;
    const key = index + 1;
    const rate = config.payouts[symbol - 2][count - 3];
    rates[key] = rate;
    state.wp[key] = { Value: line.slice(0, count) };
    state.lw[key] = (unit * rate) / 100;
    payout += unit * rate;
  }
  if (payout) state.rwsp = JSON.stringify(rates).replace(/:(\d+)/g, ":$1.0");
  return { state, payout };
}

/** 将分转换为校验串的金额文本，整元仍带一位小数。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按行输出转换后的盘面，随后按线号拼接中奖符号、列行坐标及原注。 */
export function hashResult(state: SlotCommonResponse, turn: number, bet: number, payout: number) {
  const { rl, wp } = state;
  let hash = `${turn}:`;
  for (let i = 0; i < 4; i++) {
    hash += `${rl[i]};${rl[i + 4]};${rl[i + 8]};${rl[i + 12]};${rl[i + 16]}#`;
  }
  const stake = `MV#${decimal(bet)}#MT#1#`;
  if (!payout) hash += stake;
  for (const { Value } of Object.values(wp)) {
    hash += `R#${rl[Value[0]]}#`;
    for (const pos of Value) hash += `${Math.floor(pos / 4)}${pos % 4}`;
    hash += `#${stake}`;
  }
  return `${hash}MG#${payout ? decimal(payout) : "0"}#`;
}
