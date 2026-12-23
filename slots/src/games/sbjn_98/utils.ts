import type { RandomInt } from "../../core/baseLogic";
import type { SlotCommonResponse } from "../../proto/98";
import { config } from "./config";

/** 按整数权重抽下标，相邻两段排除同一符号，避免合并成更长的段。 */
function pick(weights: readonly number[], random: RandomInt, exclude = -1) {
  let total = 0;
  for (let i = 0; i < weights.length; i++) if (i !== exclude) total += weights[i];
  let draw = random(total);
  for (let i = 0; i < weights.length; i++) {
    if (i !== exclude && (draw -= weights[i]) < 0) return i;
  }
  throw new RangeError("INVALID_RANDOM_DRAW");
}

/** 生成列优先的 3、4、3 行停轴，福牛模式的第三轴与第一轴同步。 */
export function rollBoard(ox: boolean, random: RandomInt) {
  const rl: number[] = [];
  const reels = ox ? config.ox : config.normal;
  for (const [index, reel] of reels.entries()) {
    const patterns = index === 1 ? config.middleRuns : config.outerRuns;
    const runs = patterns[pick(reel.runs, random)];
    const weights = runs.length === 1 ? reel.stack : reel.mixed;
    let symbol = -1;
    for (const size of runs) {
      symbol = pick(weights, random, symbol);
      for (let i = 0; i < size; i++) rl.push(symbol);
    }
    if (index !== 1) rl.push(config.blank);
  }
  if (ox) rl.push(rl[0], rl[1], rl[2], config.blank);
  return rl;
}

/** 判断指定范围的可见符号能否由同一种图案和百搭组成。 */
function uniform(rl: number[], end: number) {
  let kind: number = config.wild;
  for (let i = 0; i < end; i++) {
    const id = rl[i];
    if (id === config.blank || id === config.wild) continue;
    if (kind !== config.wild && id !== kind) return false;
    kind = id;
  }
  return true;
}

/** 校验串的展示金额最少保留一位小数，分位非零时保留两位。 */
function decimal(cents: number) {
  return (cents / 100).toFixed(cents % 10 ? 2 : 1);
}

/** 按线结算，返回整数分。十倍只计入总奖，线奖、原始赔率和校验串 MT 不乘十。 */
export function evaluate(state: SlotCommonResponse, unit: number, turn: number, ox: boolean) {
  const { rl, wp, lw } = state;
  const bet = unit * config.lines.length;
  let hash = `${turn}:`;
  for (let i = 0; i < 4; i++) hash += `${rl[i]};${rl[4 + i]};${rl[8 + i]}#`;
  const suffix = `MV#${decimal(bet)}#MT#1#`;
  let rates = "";
  let total = 0;
  for (const [index, line] of config.lines.entries()) {
    const [a, b, c] = line;
    const kind = rl[a] || rl[b] || rl[c];
    if ((rl[a] && rl[a] !== kind) || (rl[b] && rl[b] !== kind) || (rl[c] && rl[c] !== kind)) continue;
    const key = index + 1;
    const rate = config.payouts[kind];
    const win = rate * unit;
    wp[key] = { Value: [...line] };
    lw[key] = win / 100;
    total += win;
    rates += `${rates ? "," : ""}"${key}":${rate}.0`;
    hash += `R#${kind}#0${a}1${b - 4}2${c - 8}#${suffix}`;
  }
  state.im = uniform(rl, 11);
  state.fs = uniform(rl, ox ? 3 : 8);
  const payout = total * (state.im ? config.multiplier : 1);
  state.rwsp = rates ? `{${rates}}` : "null";
  state.hashr = `${hash}${total ? "" : suffix}MG#${payout ? decimal(payout) : "0"}#`;
  const { mw, bw, mgw, smgw } = config.thresholds;
  state.gwt = payout >= bet * smgw ? 4 : payout >= bet * mgw ? 3 : payout >= bet * bw ? 2 : payout >= bet * mw ? 1 : -1;
  return payout;
}
